import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

export interface PatchPart {
  readonly patchPath: string;
  readonly size: number;
  readonly offset: number;
  readonly endOffset: number;
  readonly totalBytes: number;
}

const READ_CHUNK_BYTES = 64 * 1024;
const MAX_REPEATABLE_HEADER_BYTES = 16 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface HunkState {
  inHunk: boolean;
  baseLine: number;
  headLine: number;
  midLine: boolean;
  linePrefix: number;
  hunkHeaderSample: string;
}

const concatAll = (chunks: ReadonlyArray<Uint8Array>, totalLength: number): Uint8Array => {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
};

const extractFileHeader = (bytes: Uint8Array): Uint8Array => {
  const limit = Math.min(bytes.length, MAX_REPEATABLE_HEADER_BYTES);
  for (let index = 0; index + 3 < limit; index++) {
    if (
      bytes[index] === 0x0a &&
      bytes[index + 1] === 0x40 &&
      bytes[index + 2] === 0x40 &&
      bytes[index + 3] === 0x20
    ) {
      return bytes.slice(0, index + 1);
    }
  }
  return new Uint8Array(0);
};

const advanceHunkState = (state: HunkState, bytes: Uint8Array) => {
  let pos = 0;
  while (pos < bytes.length) {
    if (state.linePrefix === -1) {
      state.linePrefix = bytes[pos]!;
      state.hunkHeaderSample = "";
      state.midLine = true;
    }
    const nl = bytes.indexOf(0x0a, pos);
    const segmentEnd = nl === -1 ? bytes.length : nl;
    if (state.linePrefix === 0x40 && state.hunkHeaderSample.length < 64) {
      const remaining = 64 - state.hunkHeaderSample.length;
      state.hunkHeaderSample += decoder.decode(
        bytes.subarray(pos, Math.min(segmentEnd, pos + remaining)),
      );
    }
    if (nl === -1) {
      state.midLine = true;
      break;
    }
    if (state.linePrefix === 0x40) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(state.hunkHeaderSample);
      if (match) {
        state.inHunk = true;
        state.baseLine = Number(match[1]);
        state.headLine = Number(match[2]);
      }
    } else if (state.inHunk) {
      if (state.linePrefix === 0x2b) state.headLine++;
      else if (state.linePrefix === 0x2d) state.baseLine++;
      else if (state.linePrefix === 0x20) {
        state.baseLine++;
        state.headLine++;
      }
    }
    state.linePrefix = -1;
    state.hunkHeaderSample = "";
    state.midLine = false;
    pos = nl + 1;
  }
};

const chooseCut = (
  buffered: Uint8Array,
  maxPayload: number,
  eof: boolean,
  minNewlineCut: number,
): number => {
  if (eof && buffered.length <= maxPayload) return buffered.length;
  const hunkFloor = Math.max(minNewlineCut, Math.floor(maxPayload / 2));
  for (let pos = maxPayload - 1; pos >= hunkFloor; pos--) {
    if (
      buffered[pos] === 0x0a &&
      pos + 3 < buffered.length &&
      buffered[pos + 1] === 0x40 &&
      buffered[pos + 2] === 0x40 &&
      buffered[pos + 3] === 0x20
    ) {
      return pos + 1;
    }
  }
  const nl = buffered.lastIndexOf(0x0a, maxPayload - 1);
  if (nl >= minNewlineCut) return nl + 1;
  let cut = maxPayload;
  let backed = 0;
  while (cut > 1 && backed < 3 && (buffered[cut]! & 0xc0) === 0x80) {
    cut--;
    backed++;
  }
  return cut;
};

export const splitSingleFilePatch = Effect.fn("LocalReviewPatchSplit.split")(function* (input: {
  readonly patchPath: string;
  readonly totalBytes: number;
  readonly maxPartBytes: number;
  readonly nextPatchPath: () => string;
}) {
  const fs = yield* FileSystem.FileSystem;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(input.patchPath);
      let buffered: Uint8Array = new Uint8Array(0);
      let eof = false;
      const scratch = new Uint8Array(READ_CHUNK_BYTES);
      const fillTo = Effect.fn("LocalReviewPatchSplit.fillTo")(function* (minBytes: number) {
        if (eof || buffered.length >= minBytes) return;
        const chunks: Uint8Array[] = buffered.length > 0 ? [buffered] : [];
        let length = buffered.length;
        while (!eof && length < minBytes) {
          const count = Number(yield* file.read(scratch));
          if (count === 0) {
            eof = true;
            break;
          }
          chunks.push(scratch.slice(0, count));
          length += count;
        }
        buffered = concatAll(chunks, length);
      });

      yield* fillTo(MAX_REPEATABLE_HEADER_BYTES + 4);
      const fileHeader = extractFileHeader(buffered);
      const firstHunkNl = fileHeader.length > 0 ? buffered.indexOf(0x0a, fileHeader.length) : -1;
      const firstBodyOffset = firstHunkNl >= 0 ? firstHunkNl + 1 : 0;
      const state: HunkState = {
        inHunk: false,
        baseLine: 0,
        headLine: 0,
        midLine: false,
        linePrefix: -1,
        hunkHeaderSample: "",
      };
      const parts: PatchPart[] = [];
      let emittedRawBytes = 0;
      const maxPrefixBytes = Math.floor(input.maxPartBytes / 2);

      while (!eof || buffered.length > 0) {
        let prefixBytes: Uint8Array = new Uint8Array(0);
        let startsAtHunk = false;
        if (parts.length > 0) {
          yield* fillTo(4);
          if (buffered.length === 0) break;
          startsAtHunk =
            !state.midLine &&
            buffered.length >= 3 &&
            buffered[0] === 0x40 &&
            buffered[1] === 0x40 &&
            buffered[2] === 0x20;
          const continuation = startsAtHunk
            ? new Uint8Array(0)
            : encoder.encode(
                state.inHunk
                  ? `@@ -${state.baseLine} +${state.headLine} @@ (${state.midLine ? "continued mid-line" : "continued"} from byte ${emittedRawBytes} of ${input.totalBytes})\n`
                  : `# Patch continued from byte ${emittedRawBytes} of ${input.totalBytes}\n`,
              );
          const combined = concatAll(
            [fileHeader, continuation],
            fileHeader.length + continuation.length,
          );
          if (combined.length < maxPrefixBytes) prefixBytes = combined;
          else if (continuation.length < maxPrefixBytes) prefixBytes = continuation;
        }
        const maxPayload = input.maxPartBytes - prefixBytes.length;
        yield* fillTo(maxPayload + 4);
        if (buffered.length === 0) break;
        const hunkNl = startsAtHunk ? buffered.indexOf(0x0a, 0) : -1;
        const rawMinCut = parts.length === 0 ? firstBodyOffset : hunkNl >= 0 ? hunkNl + 1 : 0;
        const minNewlineCut = rawMinCut < maxPayload ? rawMinCut : 0;
        const cut = chooseCut(buffered, maxPayload, eof, minNewlineCut);
        const payload = buffered.subarray(0, cut);
        const partBytes = concatAll([prefixBytes, payload], prefixBytes.length + payload.length);
        const patchPath = input.nextPatchPath();
        yield* fs.writeFile(patchPath, partBytes);
        advanceHunkState(state, payload);
        parts.push({
          patchPath,
          size: partBytes.length,
          offset: emittedRawBytes,
          endOffset: emittedRawBytes + cut,
          totalBytes: input.totalBytes,
        });
        emittedRawBytes += cut;
        buffered = buffered.slice(cut);
      }
      return parts;
    }),
  );
});
