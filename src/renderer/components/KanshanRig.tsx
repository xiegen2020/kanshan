import { useEffect, useId, useState, type CSSProperties } from 'react';
import './kanshanRig.css';

export type KanshanMood =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'trading'
  | 'watching'
  | 'reading'
  | 'writing'
  | 'calling'
  | 'speaking'
  | 'muted'
  | 'sleeping'
  | 'celebrating'
  | 'eat';

export interface KanshanRigProps {
  mood: KanshanMood;
  /** Normalized cursor gaze vector in [-1, 1] */
  gaze?: { x: number; y: number };
  /** Optional live voice output amplitude in [0, 1] for lip-sync */
  speechLevel?: number;
  /** Compact avatars (e.g. 28px headers) omit floating external accents */
  compact?: boolean;
  /** Tag character & prop vectors for transparent desktop hit-testing */
  interactiveHit?: boolean;
  className?: string;
  'aria-label'?: string;
}

const BODY_PATH =
  'M 109 62 Q 122 59.5 133 63 C 139 50 144 38.5 150 38.5 C 157 38.5 161 55 163 77 C 167 104 171 126 170 144 C 169 166 151 178.5 121 178.5 C 90 178.5 73 166 73 144 C 73 122 76 100 80 77 C 82 55 85 38.5 91 38.5 C 97 38.5 104 50 109 62 Z';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function KanshanRig({
  mood,
  gaze,
  speechLevel,
  compact = false,
  interactiveHit = false,
  className,
  'aria-label': ariaLabel = '刘看山',
}: KanshanRigProps) {
  const uid = useId().replace(/:/g, '');
  const [blinking, setBlinking] = useState(false);

  const openEyes = mood !== 'sleeping' && mood !== 'celebrating' && mood !== 'eat';

  useEffect(() => {
    if (!openEyes) {
      setBlinking(false);
      return;
    }
    if (typeof window === 'undefined') return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    let timer = 0;
    let restore = 0;
    let second = 0;
    let secondRestore = 0;
    let active = true;

    const schedule = () => {
      const waitMs = 2600 + Math.random() * 2900;
      timer = window.setTimeout(() => {
        if (!active) return;
        if (!document.hidden) {
          setBlinking(true);
          restore = window.setTimeout(() => {
            if (!active) return;
            setBlinking(false);
            if (Math.random() < 0.22) {
              second = window.setTimeout(() => {
                if (!active || document.hidden) return;
                setBlinking(true);
                secondRestore = window.setTimeout(() => active && setBlinking(false), 115);
              }, 145);
            }
          }, 125);
        }
        schedule();
      }, waitMs);
    };

    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(restore);
      clearTimeout(second);
      clearTimeout(secondRestore);
    };
  }, [openEyes]);

  const gx = gaze ? clamp(gaze.x, -1, 1) : 0;
  const gy = gaze ? clamp(gaze.y, -1, 1) : 0;
  const effectiveGazeX = mood === 'sleeping' ? 0 : gx;
  const effectiveGazeY = mood === 'sleeping' ? 0 : gy;
  const hasSpeechLevel = typeof speechLevel === 'number' && Number.isFinite(speechLevel);

  const rigStyle = {
    '--kx': `${(effectiveGazeX * 3.6).toFixed(2)}px`,
    '--ky': `${(effectiveGazeY * 2.4).toFixed(2)}px`,
    '--k-tilt': `${(effectiveGazeX * 1.9).toFixed(2)}deg`,
    '--k-talk': hasSpeechLevel ? String(clamp(speechLevel!, 0, 1)) : '0',
  } as CSSProperties;

  const hitProps = interactiveHit
    ? ({ 'data-kanshan-hit': '1', pointerEvents: 'visiblePainted' } as const)
    : undefined;

  const bodyGradId = `kBodyGrad-${uid}`;
  const noseGradId = `kNoseGrad-${uid}`;
  const bodyClipId = `kBodyClip-${uid}`;
  const glowGradId = `kScreenGlow-${uid}`;
  const tradeGlowGradId = `kTradeGlow-${uid}`;
  const watchGlowGradId = `kWatchGlow-${uid}`;
  const deskGradId = `kDeskGrad-${uid}`;
  const laptopGradId = `kLaptopGrad-${uid}`;
  const fishGradId = `kFishGrad-${uid}`;

  const showStandingLegs = mood !== 'sleeping';
  const showDesk = mood === 'working' || mood === 'trading';
  const showDefaultArms = mood === 'idle';

  return (
    <svg
      className={[
        'kanshan-rig',
        compact ? 'compact' : '',
        hasSpeechLevel ? 'has-speech-level' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-mood={mood}
      viewBox="0 0 240 240"
      role="img"
      aria-label={ariaLabel}
      style={{ ...rigStyle, pointerEvents: 'none' }}
    >
      <defs>
        <linearGradient id={bodyGradId} x1="0.2" y1="0" x2="0.85" y2="1">
          <stop offset="0%" stopColor="#F8F6EE" />
          <stop offset="58%" stopColor="#F2EFE4" />
          <stop offset="100%" stopColor="#E8E4D7" />
        </linearGradient>

        <radialGradient id={noseGradId} cx="38%" cy="32%" r="70%">
          <stop offset="0%" stopColor="#31363C" />
          <stop offset="68%" stopColor="#191D21" />
          <stop offset="100%" stopColor="#101215" />
        </radialGradient>

        <linearGradient id={deskGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#D6A465" />
          <stop offset="100%" stopColor="#C18A49" />
        </linearGradient>

        <linearGradient id={laptopGradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#D1CFC9" />
          <stop offset="100%" stopColor="#A9A7A1" />
        </linearGradient>

        <radialGradient id={glowGradId} cx="50%" cy="62%" r="55%">
          <stop offset="0%" stopColor="#60A5FA" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#60A5FA" stopOpacity="0" />
        </radialGradient>

        <radialGradient id={tradeGlowGradId} cx="58%" cy="58%" r="55%">
          <stop offset="0%" stopColor="#F87171" stopOpacity="0.42" />
          <stop offset="55%" stopColor="#34D399" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#34D399" stopOpacity="0" />
        </radialGradient>

        <radialGradient id={watchGlowGradId} cx="52%" cy="46%" r="58%">
          <stop offset="0%" stopColor="#818CF8" stopOpacity="0.34" />
          <stop offset="60%" stopColor="#38BDF8" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
        </radialGradient>

        <linearGradient id={fishGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#778089" />
          <stop offset="48%" stopColor="#A5AEB5" />
          <stop offset="100%" stopColor="#CCD2D6" />
        </linearGradient>

        <clipPath id={bodyClipId}>
          <path d={BODY_PATH} />
        </clipPath>
      </defs>

      <g className="kanshan-rig-root">
        {/* Padded invisible stroke hit silhouette for forgiving edge grabs on transparent desktop pet */}
        {interactiveHit && (
          <path
            d={BODY_PATH}
            fill="none"
            stroke="transparent"
            strokeWidth="14"
            data-kanshan-hit="1"
            pointerEvents="stroke"
          />
        )}

        {/* 1. Fluffy round Arctic fox tail behind body */}
        <g className="kanshan-rig-tail" {...hitProps}>
          <ellipse cx="66" cy="154" rx="18" ry="16.5" fill={`url(#${bodyGradId})`} stroke="#191C20" strokeWidth="3.2" />
          <path
            d="M 51 157 C 55 167 70 170 79 164 C 72 162 61 160 51 157 Z"
            fill="#D4D0C4"
            opacity="0.82"
          />
        </g>

        {/* 2. Stubby charcoal legs (standing poses) */}
        {showStandingLegs && (
          <g className="kanshan-rig-legs" {...hitProps}>
            <path
              d="M 99 173 L 99 196 C 93 197.5 89 202.5 91 207.5 C 93 212.5 111 213.5 114.5 207.5 C 116 204.5 114.5 198.5 114.5 196 L 114.5 174 Z"
              fill="#22262A"
              stroke="#14171A"
              strokeWidth="3.1"
              strokeLinejoin="round"
            />
            <path
              d="M 129.5 174 L 129.5 196 C 129.5 200 129.5 205.5 132.5 208.5 C 136.5 212.5 154.5 211.5 156 205.5 C 157.5 200.5 151.5 196.5 144.5 195.5 L 144.5 173 Z"
              fill="#22262A"
              stroke="#14171A"
              strokeWidth="3.1"
              strokeLinejoin="round"
            />
            {/* Subtle highlight sheen on feet */}
            <ellipse cx="101" cy="204" rx="5.5" ry="2.2" fill="#3B4148" opacity="0.55" />
            <ellipse cx="144" cy="203" rx="5.5" ry="2.2" fill="#3B4148" opacity="0.55" />
          </g>
        )}

        {/* 3. Main Torso + Ears + Face Group */}
        <g className="kanshan-rig-body-group">
          <g className="kanshan-rig-head-tilt">
            {/* Base cream body */}
            <path
              d={BODY_PATH}
              fill={`url(#${bodyGradId})`}
              stroke="#191C20"
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              {...hitProps}
            />

            {/* Clipped 2.5D hand-drawn cel-shading & screen reflection */}
            <g clipPath={`url(#${bodyClipId})`} pointerEvents="none">
              {/* Left flank & belly shadow */}
              <path
                d="M 88 38 C 82 54 78 78 76 112 C 74 148 86 168 122 171 C 149 173 166 162 173 148 L 173 185 L 66 185 L 66 35 Z"
                fill="#D5D1C5"
                opacity="0.72"
              />
              {/* Right ear subtle inner shadow */}
              <path d="M 133 63 C 140 50 146 41 151 39 L 143 65 Z" fill="#D5D1C5" opacity="0.6" />
              {/* Soft blue laptop screen reflection on chest while working */}
              {mood === 'working' && (
                <ellipse
                  className="kanshan-rig-screen-glow"
                  cx="126"
                  cy="148"
                  rx="42"
                  ry="24"
                  fill={`url(#${glowGradId})`}
                />
              )}
              {/* Warm market chart glow on chest while trading stocks */}
              {mood === 'trading' && (
                <ellipse
                  className="kanshan-rig-trade-glow"
                  cx="132"
                  cy="144"
                  rx="46"
                  ry="28"
                  fill={`url(#${tradeGlowGradId})`}
                />
              )}
              {/* Soft flickering cinema ambient light while watching videos */}
              {mood === 'watching' && (
                <ellipse
                  className="kanshan-rig-cinema-glow"
                  cx="124"
                  cy="126"
                  rx="48"
                  ry="42"
                  fill={`url(#${watchGlowGradId})`}
                />
              )}
            </g>

            {/* Re-stroke crisp body outline cleanly over clipped shading */}
            <path
              d={BODY_PATH}
              fill="none"
              stroke="#191C20"
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
            {/* Forehead tiny ink notch matching original art */}
            <path
              d="M 133 63 Q 137 64 140 65.5"
              fill="none"
              stroke="#191C20"
              strokeWidth="2.6"
              strokeLinecap="round"
              pointerEvents="none"
            />

            {/* 4. Face (eyes + iconic black oval nose + under-nose shadow + expressive mouth) */}
            <g className="kanshan-rig-face" pointerEvents="none">
              {/* Under-nose crescent shadow */}
              <path
                d="M 106 109 Q 124 117 142 110 C 136 127 113 128 106 109 Z"
                fill="#CFCBC0"
                opacity="0.88"
              />

              {/* Eyes */}
              {mood === 'sleeping' ? (
                <g stroke="#16191D" strokeWidth="3.2" strokeLinecap="round" fill="none">
                  <path d="M 90 95 Q 97 99.5 104 95" />
                  <path d="M 143 95 Q 150 99.5 157 95" />
                </g>
              ) : mood === 'celebrating' || mood === 'eat' ? (
                <g stroke="#16191D" strokeWidth="3.2" strokeLinecap="round" fill="none">
                  <path d="M 90 97 Q 97 89.5 104 97" />
                  <path d="M 143 97 Q 150 89.5 157 97" />
                </g>
              ) : (
                <g className="kanshan-rig-eye-scan">
                  <g className={`kanshan-rig-eye-group${blinking ? ' blinking' : ''}`}>
                    <g className="kanshan-rig-pupil">
                      <circle cx="97" cy="94" r="4.6" fill="#15181C" />
                    </g>
                  </g>
                  <g className={`kanshan-rig-eye-group${blinking ? ' blinking' : ''}`}>
                    <g className="kanshan-rig-pupil">
                      <circle cx="150" cy="94" r="4.6" fill="#15181C" />
                    </g>
                  </g>
                  {mood === 'trading' && (
                    <g stroke="#191C20" strokeWidth="2.4" strokeLinecap="round">
                      <line x1="90" y1="84.5" x2="103" y2="87.5" />
                      <line x1="157" y1="84.5" x2="144" y2="87.5" />
                    </g>
                  )}
                </g>
              )}

              {/* Mouth */}
              {mood === 'speaking' ? (
                <g className="kanshan-rig-talk-mouth">
                  <rect x="116" y="117" width="16" height="10" rx="5" fill="#221D1F" stroke="#14171A" strokeWidth="1.6" />
                  <ellipse cx="124" cy="124.2" rx="5" ry="2.2" fill="#DE7676" />
                </g>
              ) : mood === 'celebrating' ? (
                <path
                  d="M 114 119 Q 124 131 135 119 Z"
                  fill="#231E20"
                  stroke="#14171A"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
              ) : mood === 'eat' || mood === 'watching' ? (
                <ellipse
                  className="kanshan-rig-chew"
                  cx="124"
                  cy="119.5"
                  rx={mood === 'watching' ? '4.8' : '5.5'}
                  ry={mood === 'watching' ? '3.4' : '4'}
                  fill="#231E20"
                />
              ) : mood === 'trading' ? (
                <path
                  d="M 116 121.5 Q 124 123 132 120.5"
                  fill="none"
                  stroke="#191C20"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              ) : mood === 'sleeping' || mood === 'muted' ? null : (
                <path
                  d="M 113.5 120.5 Q 124.5 126.5 135.5 119.5"
                  fill="none"
                  stroke="#191C20"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              )}

              {/* Big glossy black oval nose */}
              <ellipse
                cx="124.5"
                cy="101.5"
                rx="15.8"
                ry="14.2"
                fill={`url(#${noseGradId})`}
                stroke="#0F1114"
                strokeWidth="2.4"
              />
              <ellipse cx="127.5" cy="95.5" rx="4.2" ry="3.4" fill="#6F6E71" opacity="0.88" />
            </g>

            {/* 5. Pose-specific Arms & Held Props */}
            {showDefaultArms && (
              <>
                <g className="kanshan-rig-arm-l" {...hitProps}>
                  <path
                    d="M 80 124 C 71 133 67 151 70 164 C 71.5 169.5 78.5 170 81.5 165.5 C 83.5 167 87 165.5 87 161.5 C 85.5 151 85.5 138 87.5 128 C 88 123 83 121 80 124 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                <g className="kanshan-rig-arm-r" {...hitProps}>
                  <path
                    d="M 164 126 C 172 135 176 151 174 163 C 173 168.5 167 169 164.5 164.5 C 162.5 165.5 160 163.5 160.5 159.5 C 162.5 150 162.5 139 161 130 C 160.5 126 162.5 124.5 164 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
              </>
            )}

            {mood === 'thinking' && (
              <>
                {/* Left arm bent thoughtfully */}
                <g className="kanshan-rig-arm-l" {...hitProps}>
                  <path
                    d="M 81 124 C 72 136 74 150 86 154 C 92 156 97 151 95 146 C 90 144 87 137 89 128 C 90 123 84 121 81 124 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                {/* Right arm holding dark analytics slate board */}
                <g className="kanshan-rig-board" {...hitProps}>
                  <rect
                    x="159"
                    y="92"
                    width="36"
                    height="27"
                    rx="5"
                    fill="#232931"
                    stroke="#14171A"
                    strokeWidth="2.8"
                  />
                  <polyline
                    className="kanshan-rig-chart-line"
                    points="165,112 173,104 179,108 189,98"
                    fill="none"
                    stroke="#60A5FA"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M 164 128 C 173 130 179 124 178 117 C 177.5 113 171 113 169.5 117 C 168.5 120 165.5 122 162.5 122 C 159.5 122 160 127.5 164 128 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
              </>
            )}

            {mood === 'reading' && (
              <>
                {/* Left arm resting */}
                <g className="kanshan-rig-arm-l" {...hitProps}>
                  <path
                    d="M 80 124 C 71 134 68 151 71 163 C 72.5 168.5 79 169 82 164.5 C 84 166 87 164 87 160 C 85.5 150 85.5 138 87.5 128 C 88 123 83 121 80 124 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                {/* Folded Zhihu newspaper + right paw */}
                <g className="kanshan-rig-paper" {...hitProps}>
                  <path
                    d="M 145 111 Q 170 107 195 103 L 180 156 Q 158 159 135 163 Z"
                    fill="#E9E3D4"
                    stroke="#191C20"
                    strokeWidth="2.6"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M 149 115 Q 173 111 198 107 L 183 159 Q 161 162 138 166 Z"
                    fill="#F5F0E4"
                    stroke="#191C20"
                    strokeWidth="2.8"
                    strokeLinejoin="round"
                  />
                  {/* Newspaper photo box & print columns */}
                  <polygon points="154,122 172,119 167,138 149,141" fill="#ADA89B" />
                  <polygon points="176,118 190,116 187,127 173,129" fill="#B9B4A7" />
                  <g stroke="#7C776B" strokeWidth="1.9" strokeLinecap="round">
                    <line x1="173" y1="133" x2="185" y2="131" />
                    <line x1="171" y1="138" x2="183" y2="136" />
                    <line x1="147" y1="147" x2="165" y2="144" />
                    <line x1="145" y1="153" x2="163" y2="150" />
                    <line x1="143" y1="159" x2="160" y2="156" />
                  </g>
                  {/* Right paw clutching edge of paper */}
                  <path
                    d="M 183 131 C 193 130 198 139 192 146 C 188 150 181 149 179 144 C 177 139 178 132 183 131 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                  />
                </g>
              </>
            )}

            {mood === 'writing' && (
              <>
                {/* Notepad sheet held in front */}
                <g className="kanshan-rig-prop" {...hitProps}>
                  <polygon
                    points="92,155 162,151 177,177 109,182"
                    fill="#F6F2E6"
                    stroke="#191C20"
                    strokeWidth="2.8"
                    strokeLinejoin="round"
                  />
                  <path
                    className="kanshan-rig-ink-line"
                    d="M 114 166 Q 124 162 132 166 T 149 164"
                    fill="none"
                    stroke="#1E66D0"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                </g>
                {/* Right paw steadying paper corner */}
                <g className="kanshan-rig-arm-r" {...hitProps}>
                  <path
                    d="M 164 126 C 175 135 174 156 156 161 C 149 163 145 157 148 152 C 155 148 161 140 158 129 C 157 124 161 123 164 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                {/* Left paw holding Zhihu-blue pen tracing strokes */}
                <g className="kanshan-rig-pen-arm" {...hitProps}>
                  <path
                    d="M 81 124 C 73 142 86 158 106 159 C 113 159 116 153 111 148 C 98 147 89 139 90 127 C 90 122 84 120 81 124 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                  <g transform="translate(106 144) rotate(-28)">
                    <rect x="-4" y="-17" width="8" height="31" rx="3.8" fill="#1E6BE6" stroke="#14171A" strokeWidth="2.4" />
                    <polygon points="-3.2,14 3.2,14 0,21" fill="#1A1D21" />
                  </g>
                </g>
              </>
            )}

            {(mood === 'calling' || mood === 'speaking') && (
              <>
                {/* Right arm relaxed */}
                <g className="kanshan-rig-arm-r" {...hitProps}>
                  <path
                    d="M 164 126 C 172 135 176 151 174 163 C 173 168.5 167 169 164.5 164.5 C 162.5 165.5 160 163.5 160.5 159.5 C 162.5 150 162.5 139 161 130 C 160.5 126 162.5 124.5 164 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                {/* Left arm holding retro black telephone handset up to ear */}
                <g className="kanshan-rig-handset" {...hitProps}>
                  {/* Retro handset with subtle rim highlight to separate from paw */}
                  <path
                    d="M 72 82 C 64 84 62 94 66 103 L 76 121 C 79 128 89 134 97 131 C 103 128.5 103 120 96 117 L 90 114 L 82 99 L 86 93 C 89 87 80 80 72 82 Z"
                    fill="#2B3137"
                    stroke="#111417"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M 71 89 C 69 94 71 101 76 110"
                    fill="none"
                    stroke="#525B65"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    opacity="0.85"
                  />
                  {/* Arm lifting handset */}
                  <path
                    d="M 77 135 C 65 142 61 128 69 114 C 72 108 82 108 84 114 C 85 119 81 124 79 128 C 82 131 81 135 77 135 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
              </>
            )}

            {mood === 'muted' && (
              <>
                <g className="kanshan-rig-arm-r" {...hitProps}>
                  <path
                    d="M 164 126 C 172 135 176 151 174 163 C 173 168.5 167 169 164.5 164.5 C 162.5 165.5 160 163.5 160.5 159.5 C 162.5 150 162.5 139 161 130 C 160.5 126 162.5 124.5 164 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                {/* Left arm curved up with shushing index finger right in front of nose/mouth */}
                <g className="kanshan-rig-arm-l" {...hitProps}>
                  <path
                    d="M 81 125 C 74 146 96 155 117 142 C 122 139 126 132 125 124 L 125 112 C 125 107.5 118.5 107.5 118.5 112 L 118.5 125 C 110 135 92 141 90 127 C 89.5 122 83 121 81 125 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                  {/* Curled knuckles */}
                  <circle cx="128" cy="128" r="4.5" fill="#22262A" stroke="#14171A" strokeWidth="2.4" />
                </g>
              </>
            )}

            {mood === 'sleeping' && (
              <g {...hitProps}>
                {/* Arms resting peacefully downward */}
                <path
                  d="M 89 132 C 87 147 93 164 102 174 C 105 177 111 174 109 169 C 102 159 98 145 99 132 C 99 127 90 127 89 132 Z"
                  fill="#22262A"
                  stroke="#14171A"
                  strokeWidth="3"
                />
                <path
                  d="M 153 132 C 155 147 149 164 140 174 C 137 177 131 174 133 169 C 140 159 144 145 143 132 C 143 127 152 127 153 132 Z"
                  fill="#22262A"
                  stroke="#14171A"
                  strokeWidth="3"
                />
                {/* Cute round tucked sitting paws */}
                <ellipse cx="107" cy="179" rx="11" ry="8.5" transform="rotate(14 107 179)" fill="#22262A" stroke="#14171A" strokeWidth="3" />
                <ellipse cx="136" cy="179" rx="11" ry="8.5" transform="rotate(-14 136 179)" fill="#22262A" stroke="#14171A" strokeWidth="3" />
              </g>
            )}

            {mood === 'celebrating' && (
              <>
                <g className="kanshan-rig-arm-l" {...hitProps}>
                  <path
                    d="M 78 128 C 64 114 60 93 66 79 C 68 74 75 76 75 82 C 74 94 77 109 86 119 C 89 123 82 131 78 128 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                <g className="kanshan-rig-arm-r" {...hitProps}>
                  <path
                    d="M 164 128 C 178 114 182 93 176 79 C 174 74 167 76 167 82 C 168 94 165 109 156 119 C 153 123 160 131 164 128 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
              </>
            )}

            {mood === 'eat' && (
              <g className="kanshan-rig-codfish" {...hitProps}>
                {/* Arctic codfish hugged across belly */}
                <path
                  d="M 102 136 C 110 120 144 117 166 128 L 182 117 L 178 133 L 184 145 L 166 138 C 144 150 112 151 102 136 Z"
                  fill={`url(#${fishGradId})`}
                  stroke="#191C20"
                  strokeWidth="2.8"
                  strokeLinejoin="round"
                />
                <circle cx="114" cy="133" r="2.2" fill="#15181C" />
                <path d="M 122 126 Q 126 134 122 142" fill="none" stroke="#191C20" strokeWidth="2" strokeLinecap="round" />
                <path d="M 134 123 Q 142 116 148 122" fill="#8B949C" stroke="#191C20" strokeWidth="2.2" strokeLinejoin="round" />
                {/* Left & right paws hugging the codfish */}
                <path
                  d="M 80 127 C 76 146 95 154 112 146 C 118 143 119 135 112 133 C 102 137 91 139 90 127 C 90 122 81 122 80 127 Z"
                  fill="#22262A"
                  stroke="#14171A"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
                <path
                  d="M 164 129 C 169 144 159 152 147 148 C 141 146 140 137 146 133 C 151 132 155 137 156 130 C 156 125 162 125 164 129 Z"
                  fill="#22262A"
                  stroke="#14171A"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
              </g>
            )}

            {/* Working typing paws sit behind laptop screen but above desk */}
            {mood === 'working' && (
              <>
                <g className="kanshan-rig-type-l" {...hitProps}>
                  <path
                    d="M 81 126 C 72 144 85 159 109 162 C 117 163 121 157 115 152 C 100 149 91 142 91 128 C 91 123 83 122 81 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                <g className="kanshan-rig-type-r" {...hitProps}>
                  <path
                    d="M 162 126 C 170 141 165 156 152 160 C 146 162 143 156 147 151 C 155 147 158 138 154 129 C 153 124 159 122 162 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
              </>
            )}

            {/* Trading stocks: left paw clutching coffee mug, right paw clicking mouse at desk */}
            {mood === 'trading' && (
              <>
                <g className="kanshan-rig-trade-cup" {...hitProps}>
                  <path
                    d="M 80 126 C 70 137 68 152 79 158 C 85 161 91 156 89 150 C 82 146 83 137 88 129 C 90 124 83 122 80 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                  {/* Warm ceramic trading coffee mug */}
                  <path
                    d="M 59 143 H 77 V 159 C 77 162.5 74 165 70.5 165 H 65.5 C 62 165 59 162.5 59 159 Z"
                    fill="#FFFBF2"
                    stroke="#191C20"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                  />
                  <path d="M 59 148 C 53 148 53 158 59 158" fill="none" stroke="#191C20" strokeWidth="2.4" strokeLinecap="round" />
                  <ellipse cx="68" cy="143" rx="8.5" ry="2.6" fill="#7C4A26" stroke="#191C20" strokeWidth="2" />
                  <path className="kanshan-rig-steam" d="M 65 137 Q 63 132 66 128 M 71 136 Q 73 131 70 127" fill="none" stroke="#94A3B8" strokeWidth="1.8" strokeLinecap="round" />
                </g>
                <g className="kanshan-rig-trade-r" {...hitProps}>
                  <path
                    d="M 162 126 C 173 139 170 156 155 161 C 149 163 145 157 149 152 C 158 148 161 139 156 129 C 154 124 159 122 162 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
              </>
            )}

            {/* Watching videos: striped popcorn bucket hugged in left arm + right paw munching popcorn */}
            {mood === 'watching' && (
              <>
                <g className="kanshan-rig-popcorn-bucket" {...hitProps}>
                  {/* Overflowing fluffy golden popcorn puffs */}
                  <g fill="#FEF08A" stroke="#191C20" strokeWidth="2.2" strokeLinejoin="round">
                    <circle cx="88" cy="137" r="6.8" />
                    <circle cx="99" cy="133" r="7.5" fill="#FDE047" />
                    <circle cx="110" cy="137" r="6.8" />
                    <circle cx="94" cy="142" r="6.5" fill="#FFFBEB" />
                    <circle cx="105" cy="141" r="6.5" fill="#FEF08A" />
                  </g>
                  {/* Classic red-and-white striped cinema popcorn bucket */}
                  <polygon
                    points="80,141 118,141 113,178 85,178"
                    fill="#FFFDF7"
                    stroke="#191C20"
                    strokeWidth="2.8"
                    strokeLinejoin="round"
                  />
                  <polygon points="86,142 93,142 91,177 86,177" fill="#E63946" />
                  <polygon points="99,142 106,142 105,177 98,177" fill="#E63946" />
                  <polygon points="111,142 116,142 112,177 109,177" fill="#E63946" />
                  <polygon
                    points="80,141 118,141 113,178 85,178"
                    fill="none"
                    stroke="#191C20"
                    strokeWidth="2.8"
                    strokeLinejoin="round"
                  />
                  {/* Left paw hugging the bucket */}
                  <path
                    d="M 80 126 C 68 139 68 159 83 164 C 90 166 94 159 89 154 C 80 150 79 140 86 130 C 88 125 83 122 80 126 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </g>
                {/* Right paw reaching up to munch a popcorn puff */}
                <g className="kanshan-rig-munch-arm" {...hitProps}>
                  <path
                    d="M 164 127 C 173 141 163 154 143 145 C 136 142 135 134 142 132 C 152 135 160 137 158 128 C 157 123 162 123 164 127 Z"
                    fill="#22262A"
                    stroke="#14171A"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                  <circle cx="136" cy="135" r="5.2" fill="#FDE047" stroke="#191C20" strokeWidth="2.1" />
                </g>
              </>
            )}
          </g>
        </g>

        {/* 6. Wooden Desk foreground (working laptop / trading K-line monitor) */}
        {showDesk && (
          <g className="kanshan-rig-desk" {...hitProps}>
            {/* 4 wooden legs */}
            <rect x="52" y="182" width="10" height="31" rx="2" fill="#B57E40" stroke="#191C20" strokeWidth="2.6" />
            <rect x="66" y="180" width="8" height="22" rx="1.8" fill="#9E6A30" stroke="#191C20" strokeWidth="2.4" />
            <rect x="178" y="182" width="10" height="31" rx="2" fill="#B57E40" stroke="#191C20" strokeWidth="2.6" />
            <rect x="166" y="180" width="8" height="22" rx="1.8" fill="#9E6A30" stroke="#191C20" strokeWidth="2.4" />
            {/* Tabletop & front bevel */}
            <polygon
              points="54,158 186,158 201,175 39,175"
              fill={`url(#${deskGradId})`}
              stroke="#191C20"
              strokeWidth="2.8"
              strokeLinejoin="round"
            />
            <rect x="39" y="175" width="162" height="8" rx="2" fill="#B57F41" stroke="#191C20" strokeWidth="2.8" />
            {mood === 'working' ? (
              <>
                {/* Silver laptop */}
                <polygon
                  points="100,164 148,164 155,172 110,172"
                  fill="#9E9C96"
                  stroke="#191C20"
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                />
                <polygon
                  points="119,141 169,141 162,171 112,171"
                  fill={`url(#${laptopGradId})`}
                  stroke="#191C20"
                  strokeWidth="2.6"
                  strokeLinejoin="round"
                />
                <line x1="124" y1="145" x2="164" y2="145" stroke="#ECEAE4" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
              </>
            ) : (
              /* Live K-line Stock Trading Monitor + Mouse */
              <g className="kanshan-rig-kline-screen">
                {/* Monitor stand */}
                <rect x="139" y="164" width="12" height="7" rx="1.5" fill="#334155" stroke="#191C20" strokeWidth="2.2" />
                <ellipse cx="145" cy="172" rx="17" ry="3.4" fill="#475569" stroke="#191C20" strokeWidth="2.2" />
                {/* Wide dark market display (sits cleanly below nose & mouth) */}
                <rect x="104" y="123" width="84" height="43" rx="6" fill="#141A24" stroke="#191C20" strokeWidth="2.8" />
                {/* Subtle chart grid lines */}
                <g stroke="#334155" strokeWidth="0.9" opacity="0.65">
                  <line x1="110" y1="134" x2="182" y2="134" />
                  <line x1="110" y1="145" x2="182" y2="145" />
                  <line x1="110" y1="156" x2="182" y2="156" />
                </g>
                {/* A-share candlesticks (Red = up, Green = down) */}
                <g className="kanshan-rig-candles">
                  <line x1="118" y1="146" x2="118" y2="159" stroke="#22C55E" strokeWidth="1.6" />
                  <rect x="115" y="149" width="6" height="7" rx="1" fill="#22C55E" />

                  <line x1="131" y1="140" x2="131" y2="155" stroke="#EF4444" strokeWidth="1.6" />
                  <rect x="128" y="143" width="6" height="9" rx="1" fill="#EF4444" />

                  <line x1="144" y1="137" x2="144" y2="151" stroke="#EF4444" strokeWidth="1.6" />
                  <rect x="141" y="139" width="6" height="8" rx="1" fill="#EF4444" />

                  <line x1="157" y1="139" x2="157" y2="152" stroke="#22C55E" strokeWidth="1.6" />
                  <rect x="154" y="142" width="6" height="6" rx="1" fill="#22C55E" />

                  <line x1="170" y1="128" x2="170" y2="145" stroke="#F43F5E" strokeWidth="1.8" />
                  <rect x="167" y="131" width="6" height="10" rx="1" fill="#F43F5E" />
                </g>
                {/* Live moving average trend curve */}
                <polyline
                  className="kanshan-rig-kline-trend"
                  points="113,155 126,148 140,143 155,146 171,132 180,129"
                  fill="none"
                  stroke="#FBBF24"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {/* Cute mouse on desk corner */}
                <ellipse cx="90" cy="168" rx="7.5" ry="4.2" fill="#334155" stroke="#191C20" strokeWidth="2.2" />
              </g>
            )}
          </g>
        )}

        {/* 7. Crisp Contextual Micro-Accents (hidden in compact 28px avatars) */}
        {!compact && (
          <g pointerEvents="none">
            {mood === 'thinking' && (
              <text
                className="kanshan-rig-fx-q"
                x="184"
                y="62"
                textAnchor="middle"
                fontSize="24"
                fontWeight="800"
                fill="#D98A1A"
                stroke="#FFF8DF"
                strokeWidth="2.5"
                paintOrder="stroke"
              >
                ?
              </text>
            )}

            {mood === 'sleeping' && (
              <g fontWeight="800" fill="#1F242B" stroke="#FFFFFF" strokeWidth="2.4" paintOrder="stroke">
                <text className="kanshan-rig-z1" x="122" y="42" fontSize="16">z</text>
                <text className="kanshan-rig-z2" x="134" y="28" fontSize="22">Z</text>
              </g>
            )}

            {mood === 'speaking' && (
              <g fill="none" stroke="#2563EB" strokeWidth="2.6" strokeLinecap="round">
                <path className="kanshan-rig-wave-1" d="M 54 90 Q 47 100 54 110" />
                <path className="kanshan-rig-wave-2" d="M 45 84 Q 35 100 45 116" />
              </g>
            )}

            {mood === 'muted' && (
              <g transform="translate(194 102)">
                <g className="kanshan-rig-mute-badge">
                  <circle r="13" fill="#FFF4F0" stroke="#DE4B24" strokeWidth="2.6" />
                  <path d="M -5 -3 L -1 -3 L 3 -7 L 3 7 L -1 3 L -5 3 Z" fill="#DE4B24" />
                  <line x1="-9" y1="-9" x2="9" y2="9" stroke="#DE4B24" strokeWidth="2.6" strokeLinecap="round" />
                </g>
              </g>
            )}

            {mood === 'celebrating' && (
              <g fontWeight="800" textAnchor="middle">
                <text className="kanshan-rig-spark-1" x="54" y="66" fontSize="19" fill="#F472B6">♥</text>
                <text className="kanshan-rig-spark-2" x="188" y="60" fontSize="18" fill="#F59E0B">✦</text>
                <text className="kanshan-rig-spark-3" x="120" y="26" fontSize="16" fill="#3B82F6">✦</text>
              </g>
            )}

            {mood === 'eat' && (
              <text
                className="kanshan-rig-note"
                x="122"
                y="28"
                textAnchor="middle"
                fontSize="22"
                fontWeight="800"
                fill="#1D2229"
                stroke="#FFFFFF"
                strokeWidth="2.2"
                paintOrder="stroke"
              >
                ♫
              </text>
            )}

            {mood === 'trading' && (
              <g className="kanshan-rig-trade-badge" transform="translate(186 58)">
                <rect x="-15" y="-12" width="30" height="22" rx="7" fill="#FEF2F2" stroke="#EF4444" strokeWidth="2.2" />
                <polyline
                  points="-8,4 -2,-2 3,1 9,-6"
                  fill="none"
                  stroke="#DC2626"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <polyline
                  points="4,-6 9,-6 9,-1"
                  fill="none"
                  stroke="#DC2626"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            )}

            {mood === 'watching' && (
              <g>
                <g className="kanshan-rig-play-badge" transform="translate(188 60)">
                  <rect x="-15" y="-11" width="30" height="22" rx="7" fill="#F43F5E" stroke="#191C20" strokeWidth="2.2" />
                  <polygon points="-4,-5 7,0 -4,5" fill="#FFFFFF" />
                </g>
                <text
                  className="kanshan-rig-note"
                  x="56"
                  y="68"
                  textAnchor="middle"
                  fontSize="19"
                  fontWeight="800"
                  fill="#6366F1"
                  stroke="#FFFFFF"
                  strokeWidth="2.2"
                  paintOrder="stroke"
                >
                  ♪
                </text>
              </g>
            )}
          </g>
        )}
      </g>
    </svg>
  );
}
