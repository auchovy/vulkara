package dev.vulkara.ptyctl;

import java.io.IOException;
import java.io.OutputStream;
import java.net.Socket;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.locks.ReentrantLock;

/*
 * 一条已注册的 pty 连接。
 *
 * 读线程把 OUT/DONE 放进队列，调用者在 execLock 下逐条发命令并消费队列。
 * ptyctl 同一时刻只给一个节点发一条命令；队列有界，客户端读得慢时会把
 * 背压传回 pty，而不是在内存里堆输出。
 */
final class Node {
	private static final int OUT = 1;
	private static final int DONE = 2;
	private static final int LOST = 3;
	private static final long DELIVER_WAIT_MS = 200;

	/* 输出落到哪里：TCP 客户端包成帧，HTTP 客户端写进缓冲区。 */
	interface Sink {
		void write(byte[] data) throws IOException;
	}

	private record Frame(int kind, byte[] data, int code) {
	}

	final String key;
	final String hostname;
	final String ip;
	final String policy;

	private final Server server;
	private final Socket socket;
	private final Wire.LineReader in;
	private final OutputStream out;
	private final BlockingQueue<Frame> inbox = new ArrayBlockingQueue<>(256);
	private final ReentrantLock exec = new ReentrantLock();
	private final AtomicLong seq = new AtomicLong();
	private volatile boolean closed;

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

				String[] parts = line.split(" ", 4);

				if (parts.length < 3)
					continue;

				if (parts[0].equals("OUT")) {
					if (!deliver(new Frame(OUT,
							       Wire.unb64(parts[2]),
							       0)))
						break;
				} else if (parts[0].equals("DONE")) {
					if (!deliver(new Frame(DONE, null,
							       Wire.intOr(parts[2],
									  1))))
						break;
				}
			}
		} catch (IOException | InterruptedException |
			 IllegalArgumentException ignored) {
			// 连接断开、协议错误或线程中断，下面统一收尾
		} finally {
			inbox.clear();
			inbox.offer(new Frame(LOST, null, 0));
			server.remove(this);
			close();
		}
	}

	/*
	 * 只要连接还开着就继续投递；队列满时按小块等待，让 abort() 关连接后
	 * 读线程能在一次等待内退出，不会卡死在入队上。
	 */
	private boolean deliver(Frame frame) throws InterruptedException {
		while (!closed) {
			if (inbox.offer(frame, DELIVER_WAIT_MS, TimeUnit.MILLISECONDS))
				return true;
		}

		return false;
	}

	static final class Request {
		private volatile boolean started;
		volatile boolean cancelled;
		private volatile boolean finished;

		/*
		 * 标记命令即将发出。取消和开始在同一把锁上判定，要么这之前已经
		 * 取消、命令不发，要么取消方看到 started 并收掉节点连接。
		 */
		synchronized boolean begin() {
			if (cancelled)
				return false;

			started = true;

			return true;
		}

		boolean wasStarted() {
			return started;
		}

		/*
		 * 返回是否需要在途命令立刻中止。完成和取消在同一把锁上
		 * 判定，避免命令刚结束时被迟到的心跳/断连线程杀掉节点连接。
		 */
		synchronized boolean cancel() {
			cancelled = true;

			return started && !finished;
		}

		synchronized void finish() {
			finished = true;
		}
	}

	int run(String command, Sink sink, Request request) throws IOException {
		boolean locked = false;

		try {
			while (!locked) {
				if (request.cancelled)
					throw new IOException("cancelled");

				if (exec.tryLock(200, TimeUnit.MILLISECONDS)) {
					locked = true;
					break;
				}
			}

			if (!request.begin())
				throw new IOException("cancelled");

			long id = seq.incrementAndGet();

			send("EXEC " + id + " " + Wire.b64(command));

			for (;;) {
				Frame frame = inbox.poll(200, TimeUnit.MILLISECONDS);

				if (frame == null) {
					if (request.cancelled)
						throw new IOException("cancelled");
					continue;
				}

				if (frame.kind() == OUT) {
					sink.write(frame.data());
					continue;
				}

				if (frame.kind() == DONE) {
					request.finish();
					return frame.code();
				}

				throw new IOException("node disconnected");
			}
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new IOException("interrupted");
		} finally {
			request.finish();

			if (locked)
				exec.unlock();
		}
	}

	void ping() throws IOException {
		send("PING");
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
