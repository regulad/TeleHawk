namespace TeleHawk.Server;

/// <summary>BizHawk's DS screen layouts (NDSSettings.ScreenLayoutKind).</summary>
public enum DsLayout
{
    Natural,
    Vertical,
    Horizontal,
    Hybrid,
    TopOnly,
    BottomOnly,
}

/// <summary>The DS screen settings that decide where BizHawk puts each screen in its frame.</summary>
public readonly record struct DsScreenSettings(DsLayout Layout, int RotationDegrees, int Gap, bool Inverted);

/// <summary>A rectangle of pixels.</summary>
public readonly record struct PixelRect(int X, int Y, int Width, int Height)
{
    public int[] ToArray() => [X, Y, Width, Height];
}

/// <summary>
/// Where each DS screen sits in BizHawk's frame, worked out from the user's screen settings the way
/// the DS core arranges them: BizGLPresenter.cpp's GetScreenSize for the frame's size, and melonDS's
/// ScreenLayout::Setup for the positions.
/// </summary>
/// <param name="Top">The top screen, or null where the settings leave it out of the frame.</param>
/// <param name="Bottom">The touch screen, likewise.</param>
/// <param name="Scale">The renderer's scale: a screen is 256x192 times this.</param>
public sealed record DsScreens(PixelRect? Top, PixelRect? Bottom, int Scale)
{
    public const int ScreenWidth = 256;
    public const int ScreenHeight = 192;

    /// <summary>
    /// The screens in a frame of the given size, or null where the settings don't explain it: a
    /// rotated layout, which isn't supported.
    /// </summary>
    public static DsScreens? Locate(DsScreenSettings settings, int frameWidth, int frameHeight)
    {
        if (settings.RotationDegrees == 0)
        {
            // The settings fix the frame's size at scale 1, so its height gives the scale.
            var unit = SizeAt(settings, 1).Height;
            var scale = frameHeight / unit;
            if (scale >= 1 && SizeAt(settings, scale) == (frameWidth, frameHeight))
            {
                return At(settings, frameWidth, scale);
            }
        }

        // Without OpenGL 3.1 the core writes the two screens stacked, whatever the settings say
        // (BizInterface.cpp's FrameAdvance).
        return frameWidth == ScreenWidth && frameHeight == 2 * ScreenHeight
            ? new DsScreens(new PixelRect(0, 0, ScreenWidth, ScreenHeight), new PixelRect(0, ScreenHeight, ScreenWidth, ScreenHeight), 1)
            : null;
    }

    private static (int Width, int Height) SizeAt(DsScreenSettings settings, int scale)
    {
        var width = ScreenWidth * scale;
        var height = ScreenHeight * scale;
        var gap = settings.Gap * scale;
        return settings.Layout switch
        {
            DsLayout.TopOnly or DsLayout.BottomOnly => (width, height),
            DsLayout.Horizontal => ((2 * width) + gap, height),
            // Three screens wide, plus the gap scaled by 4:3 and rounded up.
            DsLayout.Hybrid => ((3 * width) + (((gap * 4) + 2) / 3), (2 * height) + gap),
            _ => (width, (2 * height) + gap),
        };
    }

    private static DsScreens At(DsScreenSettings settings, int frameWidth, int scale)
    {
        var width = ScreenWidth * scale;
        var height = ScreenHeight * scale;
        var gap = settings.Gap * scale;
        var first = new PixelRect(0, 0, width, height);

        switch (settings.Layout)
        {
            case DsLayout.TopOnly:
                return new DsScreens(first, null, scale);
            case DsLayout.BottomOnly:
                return new DsScreens(null, first, scale);
            case DsLayout.Hybrid:
                // One screen large on the left and both at their own size in a column on the right.
                // The column is always top over bottom: inverting only changes which one is large.
                var x = frameWidth - width;
                return new DsScreens(new PixelRect(x, 0, width, height), new PixelRect(x, height + gap, width, height), scale);
            default:
                var second = settings.Layout == DsLayout.Horizontal
                    ? new PixelRect(width + gap, 0, width, height)
                    : new PixelRect(0, height + gap, width, height);
                return settings.Inverted ? new DsScreens(second, first, scale) : new DsScreens(first, second, scale);
        }
    }
}
