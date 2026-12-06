import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SelectionScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SelectionWatcherEvent {
  type: 'ready' | 'selection' | 'dismiss' | 'capture_result' | 'typing' | 'window' | 'error';
  reqId?: number;
  text?: string;
  exe?: string;
  title?: string;
  method?: 'uia' | 'clipboard';
  rect?: SelectionScreenRect;
  message?: string;
}

export interface SelectionCaptureResult {
  text: string;
  exe: string;
  method: 'uia' | 'clipboard';
  rect?: SelectionScreenRect;
}

export interface SelectionWatcherHandle {
  start(): void;
  stop(): void;
  setAutoEnabled(enabled: boolean): void;
  captureNow(timeoutMs?: number): Promise<SelectionCaptureResult>;
  isActive(): boolean;
  lastError(): string | undefined;
}

/**
 * 解析辅助进程输出的 NDJSON 行，容忍非 JSON 噪声行。
 */
export function parseWatcherLine(line: string): SelectionWatcherEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const type = obj.type;
    if (
      type !== 'ready'
      && type !== 'selection'
      && type !== 'dismiss'
      && type !== 'capture_result'
      && type !== 'typing'
      && type !== 'window'
      && type !== 'error'
    ) {
      return null;
    }
    const rawRect = obj.rect as Record<string, unknown> | undefined;
    const rect = rawRect
      && typeof rawRect.x === 'number' && Number.isFinite(rawRect.x)
      && typeof rawRect.y === 'number' && Number.isFinite(rawRect.y)
      && typeof rawRect.width === 'number' && Number.isFinite(rawRect.width) && rawRect.width > 0
      && typeof rawRect.height === 'number' && Number.isFinite(rawRect.height) && rawRect.height > 0
      ? {
          x: Math.round(rawRect.x),
          y: Math.round(rawRect.y),
          width: Math.round(rawRect.width),
          height: Math.round(rawRect.height),
        }
      : undefined;
    return {
      type,
      ...(typeof obj.reqId === 'number' ? { reqId: obj.reqId } : {}),
      ...(typeof obj.text === 'string' ? { text: obj.text } : {}),
      ...(typeof obj.exe === 'string' ? { exe: obj.exe } : {}),
      ...(typeof obj.title === 'string' ? { title: obj.title } : {}),
      ...(obj.method === 'uia' || obj.method === 'clipboard' ? { method: obj.method } : {}),
      ...(rect ? { rect } : {}),
      ...(typeof obj.message === 'string' ? { message: obj.message } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * 常驻轻量 Windows .NET 划词监听器（零管理员权限、零 C++ 原生编译依赖）：
 * 1. WH_MOUSE_LL 检测拖拽/双击松手 → 异步用 UI Automation 读取焦点选区，必要时在 STA 线程用剪贴板兜底
 * 2. 收到 stdin capture:N（由全局快捷键 Alt+Q 触发）→ 优先 UIA，读不到时复用剪贴板兜底
 * 3. Electron 退出导致 stdin EOF 时自动卸钩退出，不留孤儿进程
 */
export const SELECTION_WATCHER_PS1 = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName WindowsBase, UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing

$csharp = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

public sealed class KanshanSelectionWatcher : Form {
  private const int WH_KEYBOARD_LL = 13;
  private const int WH_MOUSE_LL = 14;
  private const int WM_KEYDOWN = 0x0100;
  private const int WM_LBUTTONDOWN = 0x0201;
  private const int WM_LBUTTONUP = 0x0202;
  private const int WM_RBUTTONDOWN = 0x0204;
  private const int WM_MOUSEWHEEL = 0x020A;
  private const uint LLKHF_INJECTED = 0x10;

  private const uint INPUT_KEYBOARD = 1;
  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const ushort VK_LCONTROL = 0xA2;
  private const ushort VK_LMENU = 0xA4;
  private const ushort VK_RMENU = 0xA5;
  private const ushort VK_LSHIFT = 0xA0;
  private const ushort VK_RSHIFT = 0xA1;
  private const ushort VK_LWIN = 0x5B;
  private const ushort VK_RWIN = 0x5C;
  private const ushort VK_C = 0x43;
  private const ushort VK_Q = 0x51;

  private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
  private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  private struct KBDLLHOOKSTRUCT {
    public uint vkCode;
    public uint scanCode;
    public uint flags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT {
    public int x;
    public int y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSLLHOOKSTRUCT {
    public POINT pt;
    public uint mouseData;
    public uint flags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct INPUT {
    public uint type;
    public InputUnion U;
  }

  [StructLayout(LayoutKind.Explicit)]
  private struct InputUnion {
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public MOUSEINPUT mi;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);

  [DllImport("user32.dll")]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll")]
  private static extern uint GetClipboardSequenceNumber();

  [DllImport("user32.dll", SetLastError = true)]
  private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  private static readonly object EmitLock = new object();
  private static readonly HashSet<string> ClipboardFallbackBlockedApps = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "windowsterminal.exe", "cmd.exe", "powershell.exe", "pwsh.exe", "conhost.exe",
    "mintty.exe", "wezterm-gui.exe", "alacritty.exe", "hyper.exe", "git-bash.exe",
    "keepass.exe", "keepassxc.exe", "1password.exe", "bitwarden.exe", "mstsc.exe",
    "taskmgr.exe", "electron.exe", "zhihu-pet.exe", "kanshan.exe", "unknown",
  };
  private IntPtr _hookId = IntPtr.Zero;
  private IntPtr _kbdHookId = IntPtr.Zero;
  private LowLevelMouseProc _hookProc;
  private LowLevelKeyboardProc _kbdHookProc;
  private readonly System.Windows.Forms.Timer _checkTimer;
  private readonly System.Windows.Forms.Timer _windowTimer;
  private IntPtr _selectionWindow = IntPtr.Zero;
  private long _lastTypingEmitTick = 0;
  private IntPtr _lastWindowHwnd = IntPtr.Zero;
  private string _lastWindowTitle = "";

  private volatile bool _autoEnabled = true;
  private int _generation = 0;

  private bool _leftDown = false;
  private int _downX = 0;
  private int _downY = 0;
  private long _downTick = 0;
  private int _lastUpX = 0;
  private int _lastUpY = 0;
  private long _lastUpTick = 0;
  private int _selStartX = 0;
  private int _selStartY = 0;
  private int _selEndX = 0;
  private int _selEndY = 0;
  private bool _selWasDoubleClick = false;

  public KanshanSelectionWatcher() {
    this.ShowInTaskbar = false;
    this.WindowState = FormWindowState.Minimized;
    this.Opacity = 0;
    this.FormBorderStyle = FormBorderStyle.None;
    this.Width = 1;
    this.Height = 1;

    _checkTimer = new System.Windows.Forms.Timer();
    _checkTimer.Interval = 95;
    _checkTimer.Tick += OnCheckTimerTick;

    _windowTimer = new System.Windows.Forms.Timer();
    _windowTimer.Interval = 1000;
    _windowTimer.Tick += OnWindowTimerTick;

    _hookProc = HookCallback;
    _kbdHookProc = KeyboardHookCallback;
    this.Load += (s, e) => {
      this.Hide();
      using (var proc = Process.GetCurrentProcess())
      using (var mod = proc.MainModule) {
        IntPtr hMod = GetModuleHandle(mod != null ? mod.ModuleName : null);
        _hookId = SetWindowsHookEx(WH_MOUSE_LL, _hookProc, hMod, 0);
        _kbdHookId = SetWindowsHookEx(WH_KEYBOARD_LL, _kbdHookProc, hMod, 0);
      }
      _windowTimer.Start();
      StartStdinReader();
      EmitJson("{\"type\":\"ready\"}");
    };

    this.FormClosed += (s, e) => {
      _windowTimer.Stop();
      if (_hookId != IntPtr.Zero) {
        UnhookWindowsHookEx(_hookId);
        _hookId = IntPtr.Zero;
      }
      if (_kbdHookId != IntPtr.Zero) {
        UnhookWindowsHookEx(_kbdHookId);
        _kbdHookId = IntPtr.Zero;
      }
    };
  }

  private static string JsonEscape(string s) {
    if (string.IsNullOrEmpty(s)) return "";
    var sb = new StringBuilder(s.Length + 16);
    foreach (char c in s) {
      switch (c) {
        case '\\': sb.Append("\\\\"); break;
        case '"': sb.Append("\\\""); break;
        case '\n': sb.Append("\\n"); break;
        case '\r': sb.Append("\\r"); break;
        case '\t': sb.Append("\\t"); break;
        default:
          if (c < 0x20) sb.Append("\\u" + ((int)c).ToString("x4"));
          else sb.Append(c);
          break;
      }
    }
    return sb.ToString();
  }

  private static void EmitJson(string json) {
    lock (EmitLock) {
      try {
        Console.Out.WriteLine(json);
        Console.Out.Flush();
      } catch { }
    }
  }

  private static string GetForegroundProcessName(IntPtr hwnd) {
    try {
      if (hwnd == IntPtr.Zero) return "unknown";
      uint pid = 0;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid == 0) return "unknown";
      using (var p = Process.GetProcessById((int)pid)) {
        return (p.ProcessName + ".exe").ToLowerInvariant();
      }
    } catch {
      return "unknown";
    }
  }

  private static string TryReadUiaSelection(out int rx, out int ry, out int rw, out int rh) {
    rx = 0; ry = 0; rw = 0; rh = 0;
    try {
      AutomationElement el = AutomationElement.FocusedElement;
      if (el == null || el.Current.IsPassword) return "";

      AutomationElement cur = el;
      for (int depth = 0; depth < 6 && cur != null; depth++) {
        object patObj;
        if (cur.TryGetCurrentPattern(TextPattern.Pattern, out patObj)) {
          var tp = patObj as TextPattern;
          if (tp != null) {
            var ranges = tp.GetSelection();
            if (ranges != null && ranges.Length > 0) {
              var sb = new StringBuilder();
              double minX = double.MaxValue, minY = double.MaxValue;
              double maxX = double.MinValue, maxY = double.MinValue;
              bool hasRect = false;
              foreach (var r in ranges) {
                string part = r.GetText(4096);
                if (!string.IsNullOrEmpty(part)) {
                  if (sb.Length > 0) sb.Append('\n');
                  sb.Append(part);
                  try {
                    var rects = r.GetBoundingRectangles();
                    if (rects != null) {
                      foreach (var b in rects) {
                        if (b.Width > 0 && b.Height > 0 && !double.IsInfinity(b.X) && !double.IsInfinity(b.Y)) {
                          if (b.Left < minX) minX = b.Left;
                          if (b.Top < minY) minY = b.Top;
                          if (b.Right > maxX) maxX = b.Right;
                          if (b.Bottom > maxY) maxY = b.Bottom;
                          hasRect = true;
                        }
                      }
                    }
                  } catch { }
                  if (sb.Length >= 4096) break;
                }
              }
              string res = sb.ToString().Trim();
              if (!string.IsNullOrEmpty(res)) {
                if (hasRect && maxX > minX && maxY > minY) {
                  rx = (int)Math.Round(minX);
                  ry = (int)Math.Round(minY);
                  rw = (int)Math.Round(maxX - minX);
                  rh = (int)Math.Round(maxY - minY);
                }
                return res;
              }
            }
          }
        }
        try {
          cur = TreeWalker.RawViewWalker.GetParent(cur);
        } catch {
          break;
        }
      }
    } catch { }
    return "";
  }

  private static string FormatRectField(int x, int y, int w, int h) {
    if (w <= 0 || h <= 0) return "";
    return ",\"rect\":{\"x\":" + x + ",\"y\":" + y + ",\"width\":" + w + ",\"height\":" + h + "}";
  }

  private static INPUT MakeKey(ushort vk, bool keyUp) {
    return new INPUT {
      type = INPUT_KEYBOARD,
      U = new InputUnion {
        ki = new KEYBDINPUT {
          wVk = vk,
          wScan = 0,
          dwFlags = keyUp ? KEYEVENTF_KEYUP : 0,
          time = 0,
          dwExtraInfo = IntPtr.Zero
        }
      }
    };
  }

  // Must run on the WinForms STA thread.
  private string CaptureViaLosslessClipboard(IntPtr hwnd, int timeoutMs) {
    if (GetForegroundWindow() != hwnd) return "";
    uint seqBefore = GetClipboardSequenceNumber();
    var backup = new DataObject();
    try {
      var focused = AutomationElement.FocusedElement;
      if (focused == null || focused.Current.IsPassword) return "";

      var original = Clipboard.GetDataObject();
      if (original != null) {
        foreach (string format in original.GetFormats(false)) {
          object data = original.GetData(format, false);
          if (data == null) return "";
          backup.SetData(format, false, data);
        }
      }
      if (!focused.Equals(AutomationElement.FocusedElement)) return "";
    } catch {
      return "";
    }
    if (GetForegroundWindow() != hwnd || GetClipboardSequenceNumber() != seqBefore) return "";

    // 释放可能仍按住的修饰键（例如 Alt+Q 刚按下），再发送 Ctrl+C
    INPUT[] keys = new INPUT[] {
      MakeKey(VK_LMENU, true),
      MakeKey(VK_RMENU, true),
      MakeKey(VK_LSHIFT, true),
      MakeKey(VK_RSHIFT, true),
      MakeKey(VK_LWIN, true),
      MakeKey(VK_RWIN, true),
      MakeKey(VK_Q, true),
      MakeKey(VK_LCONTROL, false),
      MakeKey(VK_C, false),
      MakeKey(VK_C, true),
      MakeKey(VK_LCONTROL, true),
    };
    if (SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT))) == 0) return "";

    var sw = Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < timeoutMs) {
      Thread.Sleep(10);
      uint copiedSeq = GetClipboardSequenceNumber();
      if (copiedSeq == seqBefore) continue;
      try {
        if (GetForegroundWindow() != hwnd) return "";
        string captured = Clipboard.GetText().Trim();
        return GetClipboardSequenceNumber() == copiedSeq ? captured : "";
      } catch {
        return "";
      } finally {
        try {
          if (GetClipboardSequenceNumber() == copiedSeq) {
            Clipboard.SetDataObject(backup, true, 1, 10);
          }
        } catch { }
      }
    }
    return "";
  }

  private IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int msg = wParam.ToInt32();
      var info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
      long now = Environment.TickCount;

      if (msg == WM_LBUTTONDOWN) {
        Interlocked.Increment(ref _generation);
        _leftDown = true;
        _downX = info.pt.x;
        _downY = info.pt.y;
        _downTick = now;
        try {
          this.BeginInvoke((Action)(() => {
            _checkTimer.Stop();
            EmitJson("{\"type\":\"dismiss\"}");
          }));
        } catch { }
      } else if (msg == WM_RBUTTONDOWN || msg == WM_MOUSEWHEEL) {
        Interlocked.Increment(ref _generation);
        try {
          this.BeginInvoke((Action)(() => {
            _checkTimer.Stop();
            EmitJson("{\"type\":\"dismiss\"}");
          }));
        } catch { }
      } else if (msg == WM_LBUTTONUP && _leftDown) {
        _leftDown = false;
        int dx = info.pt.x - _downX;
        int dy = info.pt.y - _downY;
        double dist = Math.Sqrt(dx * dx + dy * dy);
        long holdMs = Math.Abs(now - _downTick);

        int d2x = info.pt.x - _lastUpX;
        int d2y = info.pt.y - _lastUpY;
        bool isDoubleClick = Math.Abs(now - _lastUpTick) <= 450 && Math.Sqrt(d2x * d2x + d2y * d2y) <= 10;
        _lastUpX = info.pt.x;
        _lastUpY = info.pt.y;
        _lastUpTick = now;

        bool likelySelection = (dist >= 12 && holdMs >= 65 && holdMs <= 15000) || isDoubleClick;
        if (likelySelection && _autoEnabled) {
          IntPtr hwnd = GetForegroundWindow();
          int sx = _downX, sy = _downY, ex = info.pt.x, ey = info.pt.y;
          bool dbl = isDoubleClick;
          try {
            this.BeginInvoke((Action)(() => {
              _selectionWindow = hwnd;
              _selStartX = sx;
              _selStartY = sy;
              _selEndX = ex;
              _selEndY = ey;
              _selWasDoubleClick = dbl;
              _checkTimer.Stop();
              _checkTimer.Start();
            }));
          } catch { }
        }
      }
    }
    return CallNextHookEx(_hookId, nCode, wParam, lParam);
  }

  private static string GetWindowTitleText(IntPtr hwnd) {
    try {
      if (hwnd == IntPtr.Zero) return "";
      var sb = new StringBuilder(256);
      int len = GetWindowText(hwnd, sb, sb.Capacity);
      return len > 0 ? sb.ToString(0, len).Trim() : "";
    } catch {
      return "";
    }
  }

  private static bool IsTypingKey(uint vk) {
    // 仅检测是否为真实打字键（含中文输入法 VK_PROCESSKEY=0xE5），绝不记录具体按键内容
    return (vk >= 0x30 && vk <= 0x39)
      || (vk >= 0x41 && vk <= 0x5A)
      || (vk >= 0x60 && vk <= 0x6F)
      || (vk >= 0xBA && vk <= 0xDF)
      || vk == 0x20 || vk == 0x08 || vk == 0x0D || vk == 0x09 || vk == 0xE5;
  }

  private IntPtr KeyboardHookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0 && wParam == (IntPtr)WM_KEYDOWN) {
      var info = Marshal.PtrToStructure<KBDLLHOOKSTRUCT>(lParam);
      if ((info.flags & LLKHF_INJECTED) == 0 && IsTypingKey(info.vkCode)) {
        long now = Environment.TickCount;
        if (now - _lastTypingEmitTick >= 650 || now < _lastTypingEmitTick) {
          _lastTypingEmitTick = now;
          EmitJson("{\"type\":\"typing\"}");
        }
      }
    }
    return CallNextHookEx(_kbdHookId, nCode, wParam, lParam);
  }

  private void OnWindowTimerTick(object sender, EventArgs e) {
    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero) return;
    string title = GetWindowTitleText(hwnd);
    if (title.Length > 160) title = title.Substring(0, 160);
    if (hwnd == _lastWindowHwnd && title == _lastWindowTitle) return;
    _lastWindowHwnd = hwnd;
    _lastWindowTitle = title;
    string exe = GetForegroundProcessName(hwnd);
    EmitJson("{\"type\":\"window\",\"exe\":\"" + JsonEscape(exe) + "\",\"title\":\"" + JsonEscape(title) + "\"}");
  }

  private void OnCheckTimerTick(object sender, EventArgs e) {
    _checkTimer.Stop();
    if (!_autoEnabled) return;
    IntPtr hwnd = _selectionWindow;
    int sx = _selStartX, sy = _selStartY, ex = _selEndX, ey = _selEndY;
    bool dbl = _selWasDoubleClick;
    int gen = Interlocked.Increment(ref _generation);
    Task.Run(() => {
      if (GetForegroundWindow() != hwnd) return;
      string exe = GetForegroundProcessName(hwnd);
      int rx = 0, ry = 0, rw = 0, rh = 0;
      string text = TryReadUiaSelection(out rx, out ry, out rw, out rh);
      string method = "uia";
      if (string.IsNullOrWhiteSpace(text) && !ClipboardFallbackBlockedApps.Contains(exe)) {
        try {
          text = (string)this.Invoke((Func<string>)(() =>
            _autoEnabled && gen == Volatile.Read(ref _generation)
              ? CaptureViaLosslessClipboard(hwnd, 160)
              : ""));
          method = "clipboard";
        } catch (InvalidOperationException) {
          return;
        }
      }
      if (!_autoEnabled || gen != Volatile.Read(ref _generation) || GetForegroundWindow() != hwnd) return;
      if (string.IsNullOrWhiteSpace(text)) return;
      if (rw <= 0 || rh <= 0) {
        if (dbl) {
          rx = ex - 54;
          ry = ey - 16;
          rw = 108;
          rh = 32;
        } else {
          rx = Math.Min(sx, ex);
          ry = Math.Min(sy, ey) - 12;
          rw = Math.Max(48, Math.Abs(ex - sx));
          rh = Math.Max(28, Math.Abs(ey - sy) + 24);
        }
      }
      if (text.Length > 2000) text = text.Substring(0, 2000);
      EmitJson("{\"type\":\"selection\",\"text\":\"" + JsonEscape(text) + "\",\"exe\":\"" + JsonEscape(exe) + "\",\"method\":\"" + method + "\"" + FormatRectField(rx, ry, rw, rh) + "}");
    });
  }

  private void HandleCaptureCommand(int reqId) {
    _checkTimer.Stop();
    Interlocked.Increment(ref _generation);
    IntPtr hwnd = GetForegroundWindow();
    string exe = GetForegroundProcessName(hwnd);
    int rx = 0, ry = 0, rw = 0, rh = 0;
    string text = TryReadUiaSelection(out rx, out ry, out rw, out rh);
    string method = "uia";
    if (string.IsNullOrWhiteSpace(text) && !ClipboardFallbackBlockedApps.Contains(exe)) {
      text = CaptureViaLosslessClipboard(hwnd, 240);
      method = "clipboard";
    }
    if (GetForegroundWindow() != hwnd) text = "";
    if (text.Length > 2000) text = text.Substring(0, 2000);
    EmitJson(
      "{\"type\":\"capture_result\",\"reqId\":" + reqId +
      ",\"text\":\"" + JsonEscape(text) +
      "\",\"exe\":\"" + JsonEscape(exe) +
      "\",\"method\":\"" + method + "\"" +
      FormatRectField(rx, ry, rw, rh) + "}"
    );
  }

  private void StartStdinReader() {
    var t = new Thread(() => {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) {
          string cmd = line.Trim();
          if (cmd == "pause") {
            _autoEnabled = false;
          } else if (cmd == "resume") {
            _autoEnabled = true;
          } else if (cmd == "quit") {
            break;
          } else if (cmd.StartsWith("capture:")) {
            int reqId = 0;
            int.TryParse(cmd.Substring(8), out reqId);
            try {
              this.BeginInvoke((Action)(() => HandleCaptureCommand(reqId)));
            } catch { }
          }
        }
      } catch { } finally {
        try {
          this.BeginInvoke((Action)(() => this.Close()));
        } catch {
          Application.Exit();
        }
      }
    });
    t.IsBackground = true;
    t.Start();
  }
}
'@

Add-Type -TypeDefinition $csharp -ReferencedAssemblies WindowsBase, UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
$form = New-Object KanshanSelectionWatcher
[System.Windows.Forms.Application]::Run($form)
`;

export function createSelectionWatcher(opts: {
  dataDir: string;
  onSelection: (ev: SelectionCaptureResult) => void;
  onDismiss?: () => void;
  onTyping?: () => void;
  onWindowChange?: (ev: { exe: string; title: string }) => void;
  log?: (msg: string) => void;
  platform?: NodeJS.Platform;
}): SelectionWatcherHandle {
  const platform = opts.platform ?? process.platform;
  const log = opts.log ?? (() => {});
  let child: ChildProcessWithoutNullStreams | null = null;
  let ready = false;
  let stopped = false;
  let autoEnabled = true;
  let errMsg: string | undefined;
  let reqSeq = 1;
  let stdoutBuf = '';
  const pendingCaptures = new Map<
    number,
    { resolve: (r: SelectionCaptureResult) => void; timer: NodeJS.Timeout }
  >();

  function resolveAllPendingEmpty(): void {
    for (const [id, entry] of pendingCaptures) {
      clearTimeout(entry.timer);
      entry.resolve({ text: '', exe: 'unknown', method: 'uia' });
      pendingCaptures.delete(id);
    }
  }

  function handleEvent(ev: SelectionWatcherEvent): void {
    if (ev.type === 'ready') {
      ready = true;
      errMsg = undefined;
      log('selection-watcher ready (Windows UIA + WH_MOUSE_LL)');
      sendLine(autoEnabled ? 'resume' : 'pause');
      return;
    }
    if (ev.type === 'dismiss') {
      opts.onDismiss?.();
      return;
    }
    if (ev.type === 'typing') {
      opts.onTyping?.();
      return;
    }
    if (ev.type === 'window') {
      opts.onWindowChange?.({
        exe: ev.exe ?? 'unknown',
        title: ev.title ?? '',
      });
      return;
    }
    if (ev.type === 'selection' && ev.text) {
      opts.onSelection({
        text: ev.text,
        exe: ev.exe ?? 'unknown',
        method: ev.method ?? 'uia',
        ...(ev.rect ? { rect: ev.rect } : {}),
      });
      return;
    }
    if (ev.type === 'capture_result' && typeof ev.reqId === 'number') {
      const entry = pendingCaptures.get(ev.reqId);
      if (entry) {
        clearTimeout(entry.timer);
        pendingCaptures.delete(ev.reqId);
        entry.resolve({
          text: ev.text ?? '',
          exe: ev.exe ?? 'unknown',
          method: ev.method ?? 'uia',
          ...(ev.rect ? { rect: ev.rect } : {}),
        });
      }
      return;
    }
    if (ev.type === 'error' && ev.message) {
      errMsg = ev.message;
      log(`selection-watcher error: ${ev.message}`);
    }
  }

  function sendLine(line: string): void {
    if (!child || child.killed || !child.stdin.writable) return;
    try {
      child.stdin.write(`${line}\n`);
    } catch {
      // ignore broken pipe on shutdown
    }
  }

  return {
    start() {
      if (platform !== 'win32') {
        errMsg = 'non-windows platform';
        return;
      }
      if (child) return;
      stopped = false;
      ready = false;
      errMsg = undefined;

      const scriptPath = join(opts.dataDir, 'selection-watcher.ps1');
      // 写 UTF-8 BOM 确保 Windows PowerShell 5.1 无乱码读取
      writeFileSync(scriptPath, `\uFEFF${SELECTION_WATCHER_PS1}`, 'utf8');

      const proc = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      child = proc;

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        stdoutBuf += chunk;
        let idx = stdoutBuf.indexOf('\n');
        while (idx !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          const ev = parseWatcherLine(line);
          if (ev) handleEvent(ev);
          idx = stdoutBuf.indexOf('\n');
        }
      });

      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk: string) => {
        const msg = chunk.trim();
        if (msg) {
          errMsg = msg.slice(0, 240);
          log(`selection-watcher stderr: ${errMsg}`);
        }
      });

      proc.on('error', (err) => {
        errMsg = err.message;
        ready = false;
        child = null;
        resolveAllPendingEmpty();
        log(`selection-watcher spawn error: ${err.message}`);
      });

      proc.on('exit', (code) => {
        ready = false;
        child = null;
        resolveAllPendingEmpty();
        if (!stopped) {
          log(`selection-watcher exited unexpectedly code=${String(code)}`);
        }
      });
    },

    stop() {
      stopped = true;
      ready = false;
      resolveAllPendingEmpty();
      if (!child) return;
      const proc = child;
      child = null;
      try {
        proc.stdin.write('quit\n');
        proc.stdin.end();
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill();
        } catch {
          // ignore
        }
      }, 400);
    },

    setAutoEnabled(enabled: boolean) {
      autoEnabled = Boolean(enabled);
      if (ready) sendLine(autoEnabled ? 'resume' : 'pause');
    },

    captureNow(timeoutMs = 1200) {
      if (!child || !ready) {
        return Promise.resolve({ text: '', exe: 'unknown', method: 'uia' });
      }
      const reqId = reqSeq++;
      return new Promise<SelectionCaptureResult>((resolve) => {
        const timer = setTimeout(() => {
          pendingCaptures.delete(reqId);
          resolve({ text: '', exe: 'unknown', method: 'uia' });
        }, timeoutMs);
        pendingCaptures.set(reqId, { resolve, timer });
        sendLine(`capture:${reqId}`);
      });
    },

    isActive() {
      return Boolean(child && ready);
    },

    lastError() {
      return errMsg;
    },
  };
}
