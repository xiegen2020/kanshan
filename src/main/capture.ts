import { clipboard, desktopCapturer, dialog, nativeImage, type BrowserWindow } from 'electron';

export interface CapturedImage {
  dataUrl: string;
  width: number;
  height: number;
  label: string;
}

/** 读取系统剪贴板图片（Electron 45 W3C 异步 clipboard.read API），等比压到长边 <= 1024 */
export async function readClipboardImage(): Promise<CapturedImage | null> {
  try {
    const items = await clipboard.read();
    for (const item of items) {
      const mime = item.types.find((t) => t.startsWith('image/'));
      if (!mime) continue;
      const blob = await item.getType(mime);
      if (!blob || typeof (blob as Blob).arrayBuffer !== 'function') continue;
      const buf = Buffer.from(await (blob as Blob).arrayBuffer());
      const img = nativeImage.createFromBuffer(buf);
      if (img.isEmpty()) continue;

      const size = img.getSize();
      const maxSide = 1024;
      let resized = img;
      if (size.width > maxSide || size.height > maxSide) {
        const scale = maxSide / Math.max(size.width, size.height);
        resized = img.resize({
          width: Math.max(16, Math.round(size.width * scale)),
          height: Math.max(16, Math.round(size.height * scale)),
          quality: 'good',
        });
      }
      const finalSize = resized.getSize();
      return {
        dataUrl: resized.toDataURL(),
        width: finalSize.width,
        height: finalSize.height,
        label: `剪贴板图片 ${finalSize.width}×${finalSize.height}`,
      };
    }
  } catch {
    // 剪贴板不可读时安全回空
  }
  return null;
}

/**
 * 显式确认后截屏（04 文档隐私硬规则：绝不后台静默截屏）。
 * 使用 Electron 内建 desktopCapturer，零原生编译依赖。
 */
export async function captureScreenWithConfirm(
  parentWin: BrowserWindow | null,
  opts?: { skipDialog?: boolean },
): Promise<{ ok: boolean; cancelled?: boolean; image?: CapturedImage; error?: string }> {
  if (!opts?.skipDialog) {
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: ['截一次给刘看山看', '算了'],
      defaultId: 0,
      cancelId: 1,
      title: '截屏确认',
      message: '要截一张当前屏幕给刘看山看吗？',
      detail: '只在你点确认后截取这一次，不会连续监控，也不会自动上传到公开平台。',
    };
    const res = parentWin
      ? await dialog.showMessageBox(parentWin, options)
      : await dialog.showMessageBox(options);
    if (res.response !== 0) {
      return { ok: false, cancelled: true };
    }
  }

  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
    });
    const primary = sources[0];
    if (!primary || primary.thumbnail.isEmpty()) {
      return { ok: false, error: '未获取到屏幕画面' };
    }
    const sz = primary.thumbnail.getSize();
    return {
      ok: true,
      image: {
        dataUrl: primary.thumbnail.toDataURL(),
        width: sz.width,
        height: sz.height,
        label: `屏幕截图 ${sz.width}×${sz.height}`,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
