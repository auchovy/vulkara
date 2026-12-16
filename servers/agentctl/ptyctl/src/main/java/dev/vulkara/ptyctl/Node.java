package dev.vulkara.ptyctl;

import java.io.IOException;
import java.io.OutputStream;
import java.net.Socket;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/*
 * 一条已注册的 pty 连接。
 *
 * 同一条连接承载多条并发命令：每条命令带一个递增 id，pty 按 id 回传
 * OUT/DONE/ERR，读线程按 id 把帧投递给对应请求。单条命令取消或超时
 * 只给 pty 发 CANCEL id，不影响同一节点上的其他命令。
 *
 * 每个请求的队列有界，客户端读得慢时背压会回到 pty，而不是在内存里
 * 堆输出。
 */
final class Node {
	private static final int OUT = 1;
	private static final int DONE = 2;
	private static final int LOST = 3;
	private static final int ERR = 4;
	private static final long DELIVER_WAIT_MS = 200;

	/* 输出落到哪里：TCP 客户端包成帧，HTTP 客户端写进缓冲区。 */
	interface Sink {
		void write(byte[] data) throws IOException;
	}

	private record Frame(int kind, byte[] data, int code, String error) {
	}

	private static final class Pending {
		final long id;
		final BlockingQueue<Frame> inbox =
			new ArrayBlockingQueue<>(256);
		volatile boolean gone;

		Pending(long id) {
			this.id = id;
		}
	}

	final String key;
	final String hostname;
	final String ip;
	final String policy;

	private final Server server;
	private final Socket socket;
	private final Wire.LineReader in;
	private final OutputStream out;
	private final ConcurrentHashMap<Long, Pending> pending =
		new ConcurrentHashMap<>();
	private final AtomicLong seq = new AtomicLong();
	private volatile boolean closed;
	private volatile long pingSent = -1;
	private volatile long latencyMs = -1;

	Node(Server server, Socket socket, Wire.LineReader in, OutputStream out,
	     String hostname, String policy) {
		this.server = server;
		this.socket = socket;
		this.in = in;
		this.out = out;
		this.hostname = hostname;
		this.policy = policy;
		this.ip = socket.getInetAddress().getHostAddress();
		this.key = hostname + "@" + ip;
	}

	void start() {
		Thread.ofVirtual().name("node " + key).start(this::readLoop);
	}

	private void readLoop() {
		try {
			for (;;) {
				String line = in.readLine();

				if (line == null)
					break;

				line = line.strip();

				if (line.isEmpty())
					continue;

				if (line.equals("PONG")) {
					long sent = pingSent;

					if (sent >= 0) {
						pingSent = -1;
						latencyMs = Math.max(0,
							(System.nanoTime() - sent) /
							1_000_000);
					}

					continue;
				}

				String[] parts = line.split(" ", 3);

				if (parts.length < 3)
					continue;

				long id = Long.parseLong(parts[1]);
				Pending target = pending.get(id);

				/* 已取消或已结束请求的迟到帧直接丢掉。 */
				if (target == null)
					continue;

				if (parts[0].equals("OUT")) {
					if (!deliver(target, new Frame(OUT,
							       Wire.unb64(parts[2]),
							       0, null)))
						break;
				} else if (parts[0].equals("DONE")) {
					if (!deliver(target, new Frame(DONE, null,
							       Wire.intOr(parts[2],
									  1),
							       null)))
						break;
				} else if (parts[0].equals("ERR")) {
					if (!deliver(target, new Frame(ERR, null,
							       0,
							       Wire.unb64String(
								       parts[2]))))
						break;
				}
			}
		} catch (IOException | InterruptedException |
			 IllegalArgumentException ignored) {
			// 连接断开、协议错误或线程中断，下面统一收尾
		} finally {
			close();
			server.remove(this);

			for (Pending target : pending.values()) {
				target.inbox.clear();
				target.inbox.offer(new Frame(LOST, null, 0,
							     "node disconnected"));
			}

			pending.clear();
		}
	}

	/*
	 * 只要连接还开着就继续投递；队列满时按小块等待，让请求取消或
	 * abort() 能在一次等待内退出，不会卡死在入队上。
	 */
	private boolean deliver(Pending target, Frame frame)
		throws InterruptedException {
		while (!closed) {
			if (target.gone)
				return true;

			if (target.inbox.offer(frame, DELIVER_WAIT_MS,
					       TimeUnit.MILLISECONDS))
				return true;
		}

		return false;
	}

	/*
	 * 取消请求只置标记；正在等帧的 run() 会看到并给 pty 发 CANCEL，
	 * 不影响同一节点上其他命令。
	 */
	static final class Request {
		volatile boolean cancelled;

		void cancel() {
			this.cancelled = true;
		}
	}

	int run(String command, Sink sink, Request request) throws IOException {
		if (closed)
			throw new IOException("node disconnected");

		if (request.cancelled)
			throw new IOException("cancelled");

		long id = seq.incrementAndGet();
		Pending target = new Pending(id);
		boolean finished = false;

		pending.put(id, target);

		try {
			if (closed)
				throw new IOException("node disconnected");

			try {
				send("EXEC " + id + " " + Wire.b64(command));
			} catch (IOException e) {
				abort();
				throw e;
			}

			for (;;) {
				if (request.cancelled)
					throw new IOException("cancelled");

				Frame frame = target.inbox.poll(
					200, TimeUnit.MILLISECONDS);

				if (frame == null) {
					if (closed)
						throw new IOException(
							"node disconnected");

					continue;
				}

				if (frame.kind() == OUT) {
					sink.write(frame.data());
					continue;
				}

				if (frame.kind() == DONE) {
					finished = true;
					return frame.code();
				}

				if (frame.kind() == ERR) {
					finished = true;
					throw new IOException(frame.error());
				}

				throw new IOException("node disconnected");
			}
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new IOException("interrupted");
		} finally {
			target.gone = true;
			pending.remove(id, target);

			/* 没拿到 DONE 就离开（取消、超时或写客户端失败）时，
			 * 通知节点杀掉这一条命令的进程组。 */
			if (!finished)
				cancel(id);
		}
	}

	private void cancel(long id) {
		if (closed)
			return;

		try {
			send("CANCEL " + id);
		} catch (IOException e) {
			abort();
		}
	}

	void ping() throws IOException {
		pingSent = System.nanoTime();
		send("PING");
	}

	Long latencyMs() {
		long value = latencyMs;

		return value < 0 ? null : value;
	}

	void abort() {
		close();
		server.remove(this);
	}

	private void send(String line) throws IOException {
		synchronized (out) {
			Wire.writeLine(out, line);
		}
	}

	private void close() {
		closed = true;

		try {
			socket.close();
		} catch (IOException ignored) {
			// 已经关了
		}
	}
}
