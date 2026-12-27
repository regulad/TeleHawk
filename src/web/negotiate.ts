// The client's side of choosing a codec: of those the server offers, which this browser can decode,
// the ones it decodes in hardware first.
import type { Offer } from './protocol';

export async function decodable(offer: Offer[], failed: ReadonlySet<string>): Promise<string[]> {
  // WebCodecs exists only in secure contexts.
  if (!('VideoDecoder' in window)) {
    return [];
  }

  const candidates = await Promise.all(
    offer
      .filter(({ id }) => !failed.has(id))
      .map(async (entry) =>
        (await supported(entry)) ? { id: entry.id, efficient: await powerEfficient(entry) } : null,
      ),
  );
  const usable = candidates.filter((candidate) => candidate !== null);
  // Hardware first, keeping the server's order within each group.
  return [...usable.filter((c) => c.efficient), ...usable.filter((c) => !c.efficient)].map((c) => c.id);
}

async function supported({ codec, width, height }: Offer): Promise<boolean> {
  try {
    const answer = await VideoDecoder.isConfigSupported({ codec, codedWidth: width, codedHeight: height });
    return answer.supported === true;
  } catch {
    return false;
  }
}

/** Whether the browser says it would decode this cheaply, which in practice means in hardware. */
async function powerEfficient({ codec, width, height }: Offer): Promise<boolean> {
  try {
    const info = await navigator.mediaCapabilities.decodingInfo({
      type: 'file',
      video: { contentType: `video/mp4; codecs="${codec}"`, width, height, bitrate: 10_000_000, framerate: 60 },
    });
    return info.powerEfficient;
  } catch {
    return false;
  }
}
