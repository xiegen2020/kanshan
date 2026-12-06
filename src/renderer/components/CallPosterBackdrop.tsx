import { useEffect, useRef, useState } from 'react';
import { assetUrl } from '../lib/api';

export interface CallPosterBackdropProps {
  /** 静态封面相对路径（相对于 pet-sprites/），用于模糊延展底图、倾听静帧及降级兜底 */
  imageRelPath: string;
  /** 无缝循环动态视频相对路径（相对于 pet-sprites/） */
  videoRelPath: string;
  /** true = 播放动态视频（响铃 / 刘看山说话中）；false = 暂停并丝滑淡出，进入完全静止的安静倾听态 */
  animate?: boolean;
  /** 构图焦点位置 */
  focalPosition?: string;
  /** 额外的容器类名（如 phone-poster-bg / web-call-poster-bg / muse-voice-poster-bg） */
  className: string;
  /** 上下渐变遮罩节点 */
  children?: React.ReactNode;
}

/**
 * 全幅 3D 来电海报背景层：
 * - 底层：模糊全幅静态图延展边缘色彩，彻底消除任意纵横比留白与裁切
 * - 静帧层：纯净静态海报（用户说话倾听时完全静止不动，不抢戏、零摇晃）
 * - 动态视频层：响铃或刘看山说话时平滑淡入播放无缝循环 H.264 视频；切回倾听态时立即暂停并柔和淡出。
 */
export function CallPosterBackdrop({
  imageRelPath,
  videoRelPath,
  animate = true,
  focalPosition = '50% 46%',
  className,
  children,
}: CallPosterBackdropProps) {
  const [reducedMotion, setReducedMotion] = useState(() =>
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches),
  );
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const imageSrc = assetUrl(imageRelPath);
  const videoSrc = assetUrl(videoRelPath);
  const shouldPlayVideo = animate && !reducedMotion && !videoFailed;

  useEffect(() => {
    setVideoFailed(false);
    setVideoReady(false);
  }, [videoSrc]);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    const onChange = (ev: MediaQueryListEvent) => setReducedMotion(ev.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (shouldPlayVideo) {
      el.muted = true;
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // Autoplay policy blocked: calm still image remains cleanly visible
        });
      }
    } else {
      el.pause();
    }
  }, [shouldPlayVideo, videoSrc]);

  return (
    <div
      className={className}
      data-motion={shouldPlayVideo ? 'active' : 'still'}
      aria-hidden="true"
    >
      <img className="poster-ambient" src={imageSrc} alt="" />
      <div className="poster-hero-frame">
        <img
          className="poster-hero-still"
          src={imageSrc}
          alt=""
          style={{ objectPosition: focalPosition }}
        />
        {!reducedMotion && !videoFailed && (
          <video
            ref={videoRef}
            key={videoSrc}
            className={`poster-hero-video${shouldPlayVideo && videoReady ? ' is-active' : ''}`}
            src={videoSrc}
            poster={imageSrc}
            autoPlay={shouldPlayVideo}
            loop
            muted
            playsInline
            preload="auto"
            style={{ objectPosition: focalPosition }}
            onLoadedData={() => setVideoReady(true)}
            onCanPlay={() => setVideoReady(true)}
            onError={() => setVideoFailed(true)}
          />
        )}
      </div>
      {children}
    </div>
  );
}
