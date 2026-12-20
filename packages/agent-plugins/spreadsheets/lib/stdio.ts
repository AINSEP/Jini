import { Transform, type TransformCallback } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { defaultLimits } from "./types.js";

// A 100 MiB file grows by one third in attachment metadata. Reserve room for the tool arguments
// and JSON-RPC envelope as well. The SDK's default stdin buffer is only 10 MiB.
const maxFrameBytes = 4 * Math.ceil(defaultLimits.maxBytes / 3) + 512 * 1024;

class MessageFrames extends Transform {
  private fragments: Buffer[] = [];
  private bytes = 0;

  private append(bytes: Buffer): boolean {
    this.bytes += bytes.length;
    if (this.bytes > maxFrameBytes) return false;
    this.fragments.push(bytes);
    return true;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    let start = 0;
    for (let newline = chunk.indexOf(10); newline >= 0; newline = chunk.indexOf(10, start)) {
      // Record the newline as part of the frame so the SDK can decode it as one message.
      if (!this.append(chunk.subarray(start, newline + 1))) return done(frameTooLarge());
      this.push(Buffer.concat(this.fragments, this.bytes));
      this.fragments = [];
      this.bytes = 0;
      start = newline + 1;
    }
    // Preserve only the unterminated tail. The SDK otherwise repeatedly copies the entire buffer.
    if (start < chunk.length && !this.append(chunk.subarray(start))) return done(frameTooLarge());
    done();
  }
}

function frameTooLarge(): Error {
  return new Error("[MCP_FRAME_TOO_LARGE] Spreadsheet request exceeds the attachment and metadata byte limit.");
}

export function spreadsheetStdio(): StdioServerTransport {
  const frames = new MessageFrames();
  const transport = new StdioServerTransport(frames, process.stdout, { maxBufferSize: maxFrameBytes });
  frames.once("error", (error: Error) => {
    console.error(error.message);
    process.stdin.unpipe(frames);
    process.stdin.pause();
    void transport.close();
    process.exitCode = 1;
  });
  process.stdin.pipe(frames);
  return transport;
}
