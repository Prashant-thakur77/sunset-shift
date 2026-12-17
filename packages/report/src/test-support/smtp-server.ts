import net from "node:net";

export interface FakeSmtp {
  port: number;
  /** Every command line received, and the message data as one entry. */
  received: string[];
  stop(): Promise<void>;
}

export interface FakeSmtpOptions {
  offerStartTls?: boolean;
  /** Reply 550 to this command prefix, for example `MAIL FROM`. */
  rejectAt?: string;
  /** Never send the greeting. */
  silent?: boolean;
}

/** A scripted SMTP server on a local port. It speaks plain text only: tests inject an identity STARTTLS. */
export async function startFakeSmtp(options: FakeSmtpOptions = {}): Promise<FakeSmtp> {
  const received: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    let inData = false;
    if (!options.silent) socket.write("220 fake ready\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (inData) {
        if (!buffer.endsWith("\r\n.\r\n")) return;
        received.push(buffer);
        buffer = "";
        inData = false;
        socket.write("250 queued\r\n");
        return;
      }
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        received.push(line);
        if (options.rejectAt !== undefined && line.startsWith(options.rejectAt)) {
          socket.write("550 no\r\n");
        } else if (line.startsWith("EHLO")) {
          socket.write(
            options.offerStartTls === false
              ? "250-fake\r\n250 8BITMIME\r\n"
              : "250-fake\r\n250-STARTTLS\r\n250 8BITMIME\r\n",
          );
        } else if (line === "STARTTLS") socket.write("220 go ahead\r\n");
        else if (line.startsWith("AUTH")) socket.write("235 ok\r\n");
        else if (line === "DATA") {
          inData = true;
          socket.write("354 send\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    port: address.port,
    received,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
