// CheeseDiggScreenText.exe <game pid>   (first-party, 0.10.762)
// Reads the text that is on the game's screen right now, for CheeseDigg's effect tests ("does the money number really show
// in the game?"). Takes a picture of the game window (Windows' own window capture; a copy of the screen area when that
// comes back black, which needs the game in front), reads it with Windows' built-in text recognition in full-resolution
// tiles (small HUD numbers on big screens), prints one line of text per row, then "end". Nothing is saved or sent.
using System; using System.Collections.Generic; using System.Diagnostics; using System.Drawing; using System.Drawing.Imaging;
using System.Runtime.InteropServices; using System.Text; using System.Threading.Tasks;
using Windows.Graphics.Imaging; using Windows.Media.Ocr;
static class ScreenText {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w, ref POINT p);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr w, IntPtr dc, uint f);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  static Bitmap Grab(IntPtr w) {
    RECT r; GetClientRect(w, out r); int cw = r.R - r.L, ch = r.B - r.T; if (cw < 64 || ch < 36) return null;
    var b = new Bitmap(cw, ch, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(b)) { IntPtr dc = g.GetHdc(); try { PrintWindow(w, dc, 3); } finally { g.ReleaseHdc(dc); } }
    if (!Dark(b)) return b;
    // the window capture came back black (many DirectX 12 games): copy that part of the screen instead
    var p = new POINT(); ClientToScreen(w, ref p);
    using (var g = Graphics.FromImage(b)) g.CopyFromScreen(p.X, p.Y, 0, 0, new Size(cw, ch));
    return b;
  }
  // --console (0.10.772): game consoles print near-white text over the game picture; keep only those pixels as black ink on
  // white paper, so a bright sky behind the text does not confuse the recognition
  static void Ink(Bitmap b) {
    var r = new Rectangle(0, 0, b.Width, b.Height); var d = b.LockBits(r, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    var px = new byte[d.Stride * b.Height]; Marshal.Copy(d.Scan0, px, 0, px.Length);
    for (int i = 0; i + 3 < px.Length; i += 4) { int lo = Math.Min(px[i], Math.Min(px[i + 1], px[i + 2])), hi = Math.Max(px[i], Math.Max(px[i + 1], px[i + 2])); byte v = (byte)(lo > 185 && hi - lo < 40 ? 0 : 255); px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255; }
    Marshal.Copy(px, 0, d.Scan0, px.Length); b.UnlockBits(d);
  }
  static bool Dark(Bitmap b) { int lit = 0, n = 0; for (int y = 8; y < b.Height; y += b.Height / 24 + 1) for (int x = 8; x < b.Width; x += b.Width / 24 + 1) { var c = b.GetPixel(x, y); n++; if (c.R + c.G + c.B > 40) lit++; } return lit < n / 20; }
  static OcrEngine ocr;
  static IEnumerable<string> Read(Bitmap full) {
    int max = (int)Math.Min(OcrEngine.MaxImageDimension, 1600), step = max - 120; var rows = new List<KeyValuePair<double, string>>();
    for (int ty = 0; ty < full.Height; ty += step) for (int tx = 0; tx < full.Width; tx += step) {
      int w = Math.Min(max, full.Width - tx), h = Math.Min(max, full.Height - ty); if (w < 40 || h < 20) continue;
      using (var b = full.Clone(new Rectangle(tx, ty, w, h), PixelFormat.Format32bppArgb)) {
        var d = b.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        var bytes = new byte[d.Stride * h]; Marshal.Copy(d.Scan0, bytes, 0, bytes.Length); b.UnlockBits(d);
        var sb = SoftwareBitmap.CreateCopyFromBuffer(System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions.AsBuffer(bytes), BitmapPixelFormat.Bgra8, w, h, BitmapAlphaMode.Premultiplied);
        var res = Task.Run(async () => await ocr.RecognizeAsync(sb)).Result;
        foreach (var l in res.Lines) { double y = ty; foreach (var wd in l.Words) { y = ty + wd.BoundingRect.Y; break; } rows.Add(new KeyValuePair<double, string>(y, l.Text)); }
      }
    }
    rows.Sort((a, c) => a.Key.CompareTo(c.Key)); foreach (var r in rows) yield return r.Value;
  }
  static int Main(string[] args) {
    Console.OutputEncoding = new UTF8Encoding(false);
    try {
      SetProcessDPIAware(); int pid;
      // 2026-12-16 CheezPilot sees your game: <pid> --picture <file.jpg> saves one picture of the game window (at most 1280 px
      // wide, JPEG) for the AI to look at, only when the player asks; nothing else is read or kept
      if (args.Length == 3 && args[1] == "--picture" && int.TryParse(args[0], out pid)) {
        IntPtr pw = Process.GetProcessById(pid).MainWindowHandle; if (pw == IntPtr.Zero) { Console.WriteLine("err no window"); return 1; }
        using (var b = Grab(pw)) { if (b == null) { Console.WriteLine("err window too small"); return 1; }
          int tw = Math.Min(1280, b.Width), th = (int)Math.Round(b.Height * (tw / (double)b.Width));
          using (var s = new Bitmap(tw, th)) { using (var g = Graphics.FromImage(s)) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(b, 0, 0, tw, th); }
            var enc = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.FormatID == ImageFormat.Jpeg.Guid); var ep = new EncoderParameters(1); ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 80L);
            s.Save(args[2], enc, ep); } }
        Console.WriteLine("end"); return 0;
      }
      bool console = args.Length == 2 && args[1] == "--console"; if ((args.Length != 1 && !console) || !int.TryParse(args[0], out pid)) { Console.WriteLine("err usage"); return 2; }
      IntPtr w = Process.GetProcessById(pid).MainWindowHandle; if (w == IntPtr.Zero) { Console.WriteLine("err no window"); return 1; }
      ocr = OcrEngine.TryCreateFromUserProfileLanguages(); if (ocr == null) { Console.WriteLine("err no text recognition on this PC"); return 1; }
      using (var b = Grab(w)) { if (b == null) { Console.WriteLine("err window too small"); return 1; } if (console) Ink(b); foreach (var l in Read(b)) Console.WriteLine("t " + l.Replace('\r', ' ').Replace('\n', ' ')); }
      Console.WriteLine("end"); return 0;
    } catch (Exception e) { Console.WriteLine("err " + e.Message.Replace('\n', ' ')); return 1; }
  }
}
