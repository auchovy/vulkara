package dev.vulkara.ptyctl;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.OutputStream;
import java.net.Socket;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.locks.ReentrantLock;

/*
 * 一条已注册的 ptyc 连接。
 *
 * 读线程把 OUT/DONE 放进队列，调用者在 execLock 下逐条发命令并消费队列。
 * ptyctl 同一时刻只给一个节点发一条命令；队列有界，客户端读得慢时会把
 * 背压传回 ptyc，而不是在内存里堆输出。
 */
final class Node {
	private static final int OUT = 1;
	private static final int DONE = 2;
	private static final int LOST = 3;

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
	private final BufferedReader in;
	private final OutputStream out;
	private final BlockingQueue<Frame> inbox = new ArrayBlockingQueue<>(256);
	private final ReentrantLock exec = new ReentrantLock();
	private final AtomicLong seq = new AtomicLong();
	private volatile boolean alive = true;

	Node(Server server, Socket socket, BufferedReader in, OutputStream out,
	     String hostname, String policy) {
		this.server = server;
		this.socket = socket;
		this.in = in;
		this.out = out;
		this.hostname = hostname;
		this.policy = policy;
		this.ip = socket.getInetAddress().getHostAddress();
		this.key = hostname + "@" + ip;
		Thread.ofVirtual().name("node " + key).start(this::readLoop);
	}

	private void readLoop() {
		try {
			for (;;) {
				String line = Wire.readLine(in);

				if (line == null)
					break;

				String[] parts = line.split(" ", 4);

				if (parts[0].equals("OUT") && parts.length >= 3)
					inbox.put(new Frame(OUT, Wire.unb64(parts[2]), 0));

				if (parts[0].equals("DONE") && parts.length >= 3)
					inbox.put(new Frame(DONE, null,
							    Wire.intOr(parts[2], 1)));
			}
		} catch (IOException | InterruptedException ignored) {
			// 连接断开或线程中断，下面统一收尾
		} finally {
			alive = false;
			inbox.clear();
			inbox.offer(new Frame(LOST, null, 0));
			server.remove(this);
			close();
		}
	}

	static final class Request {
		volatile boolean started;
		volatile boolean cancelled;
		volatile boolean finished;
	}

	int run(String command, Sink sink, Request request) throws IOException {
		exec.lock();

		try {
			if (request.cancelled)
				throw new IOException("client gone");

			long id = seq.incrementAndGet();

			request.started = true;
			send("EXEC " + id + " " + Wire.b64(command));

			for (;;) {
				Frame frame = inbox.poll(200, TimeUnit.MILLISECONDS);

				if (frame == null) {
					if (request.cancelled)
						throw new IOException("client gone");
					continue;
				}

				if (frame.kind() == OUT) {
					sink.write(frame.data());
					continue;
				}

				if (frame.kind() == DONE)
					return frame.code();

				throw new IOException("node disconnected");
			}
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new IOException("interrupted");
		} finally {
			/*
			 * 命令已经结束。客户端只会在收到 DONE 之后断开，所以先
			 * 置位，断开线程就不会把它当成中途取消去杀连接。
			 */
			request.finished = true;
			exec.unlock();
		}
	}

	void ping() throws IOException {
		send("PING");
	}

	void abort() {
		alive = false;
		close();
		server.remove(this);
	}

	private void send(String line) throws IOException {
		synchronized (out) {
			Wire.writeLine(out, line);
		}
	}

	private void close() {
		try {
			socket.close();
		} catch (IOException ignored) {
			// 已经关了
		}
	}
}
