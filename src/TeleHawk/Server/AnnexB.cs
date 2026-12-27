namespace TeleHawk.Server;

/// <summary>Reads the little of an Annex B H.264 stream that the protocol needs.</summary>
public static class AnnexB
{
    public const int SequenceParameterSet = 7;
    public const int InstantaneousDecoderRefresh = 5;

    /// <summary>The type and first byte offset of every NAL unit, from the H.264 specification's Table 7-1.</summary>
    public static IEnumerable<(int Type, int Offset)> Units(byte[] data)
    {
        // Each unit follows a start code: 00 00 01, sometimes with another zero in front.
        for (var i = 0; i + 3 < data.Length; i++)
        {
            if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1)
            {
                yield return (data[i + 3] & 0x1F, i + 3);
                i += 2;
            }
        }
    }

    /// <summary>
    /// The stream's codec string (RFC 6381), which a decoder is configured with, from its sequence
    /// parameter set, or null if there is none.
    /// </summary>
    public static string? CodecString(byte[] data)
    {
        foreach (var (type, offset) in Units(data))
        {
            if (type == SequenceParameterSet && offset + 3 < data.Length)
            {
                // Profile, constraint flags and level, the three bytes after the unit's header.
                return $"avc1.{data[offset + 1]:X2}{data[offset + 2]:X2}{data[offset + 3]:X2}";
            }
        }

        return null;
    }
}
