import type { PingPoint } from '../../pingStats';

// 与 .sh-lat-panel 的 264px 宽度对齐，避免 SVG 缩放后刻度字过小。
const WIDTH = 264;
const HEIGHT = 144;
// top 为顶部 ms 单位留出独立空间；left 按刻度位数动态计算，避免数字被裁切。
const TOP_PAD = 28;
const RIGHT_PAD = 4;
const BOTTOM_PAD = 26;
/** 与 App 记录的滚动历史窗口保持一致：横轴固定显示最近 60 秒。 */
const WINDOW_MS = 60_000;

function fmtClock(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 把坐标轴上限向上取整到 1 / 2 / 5 × 10^n 的整齐刻度。 */
function niceStep(raw: number): number {
  const exp = Math.floor(Math.log10(Math.max(raw, 1)));
  const fraction = raw / 10 ** exp;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * 10 ** exp;
}

interface LatencyChartProps {
  points: PingPoint[];
}

/** 纯 SVG 延迟曲线：横轴时间、纵轴 ms，随总延迟 history 更新实时重绘。 */
export default function LatencyChart({ points }: LatencyChartProps) {
  const valid = points.filter(
    (p) => Number.isFinite(p.t) && Number.isFinite(p.ms) && p.ms >= 0,
  );
  const last = valid[valid.length - 1];
  const end = last?.t ?? 0;
  const start = end - WINDOW_MS;
  const visible = valid.filter((p) => p.t >= start);

  if (!last || visible.length === 0) {
    return (
      <div className="sh-lat-chart-wrap">
        <div className="sh-lat-empty" role="status">
          正在采样…
        </div>
        <div className="sh-lat-meta">最近 60 秒 · 每秒采样</div>
      </div>
    );
  }

  const peak = Math.max(...visible.map((p) => p.ms), 0);
  const rawMax = Math.max(20, peak * 1.15);
  const step = niceStep(rawMax / 3);
  const yMax = Math.ceil(rawMax / step) * step;
  const yTicks: number[] = [];
  for (let v = 0; v <= yMax + step * 0.001; v += step) yTicks.push(v);

  const maxLabelChars = Math.max(...yTicks.map((v) => String(Math.round(v)).length));
  const leftPad = Math.max(26, maxLabelChars * 6 + 8);
  const plotW = WIDTH - leftPad - RIGHT_PAD;
  const plotH = HEIGHT - TOP_PAD - BOTTOM_PAD;
  const xOf = (t: number) => leftPad + ((t - start) / WINDOW_MS) * plotW;
  const yOf = (ms: number) => TOP_PAD + (1 - Math.min(ms, yMax) / yMax) * plotH;
  const linePoints = visible
    .map((p) => `${xOf(p.t).toFixed(1)},${yOf(p.ms).toFixed(1)}`)
    .join(' ');
  const lastPoint = visible[visible.length - 1];
  const xTicks = [start, start + WINDOW_MS / 2, end];

  return (
    <div className="sh-lat-chart-wrap">
      <svg
        className="sh-lat-chart"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`最近 60 秒总延迟曲线，最新 ${Math.round(lastPoint.ms)} 毫秒`}
      >
        <title>最近 60 秒总延迟曲线</title>
        <text className="sh-lat-unit" x={leftPad - 6} y={12} textAnchor="end">
          ms
        </text>
        {yTicks.map((v) => {
          const y = yOf(v);
          return (
            <g key={`y-${v}`}>
              <line
                className="sh-lat-grid"
                x1={leftPad}
                x2={WIDTH - RIGHT_PAD}
                y1={y}
                y2={y}
              />
              <text
                className="sh-lat-tick"
                x={leftPad - 6}
                y={y + 3.5}
                textAnchor="end"
              >
                {Math.round(v)}
              </text>
            </g>
          );
        })}
        {xTicks.map((t, i) => {
          const x = xOf(t);
          const anchor: 'start' | 'middle' | 'end' =
            i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle';
          return (
            <g key={`x-${i}`}>
              <line
                className="sh-lat-axis"
                x1={x}
                x2={x}
                y1={TOP_PAD + plotH}
                y2={TOP_PAD + plotH + 3}
              />
              <text
                className="sh-lat-tick"
                x={x}
                y={HEIGHT - 8}
                textAnchor={anchor}
              >
                {fmtClock(t)}
              </text>
            </g>
          );
        })}
        <line
          className="sh-lat-axis"
          x1={leftPad}
          x2={leftPad}
          y1={TOP_PAD}
          y2={TOP_PAD + plotH}
        />
        <line
          className="sh-lat-axis"
          x1={leftPad}
          x2={WIDTH - RIGHT_PAD}
          y1={TOP_PAD + plotH}
          y2={TOP_PAD + plotH}
        />
        {visible.length > 1 && (
          <polyline className="sh-lat-line" points={linePoints} fill="none" />
        )}
        <circle
          className="sh-lat-dot"
          cx={xOf(lastPoint.t)}
          cy={yOf(lastPoint.ms)}
          r={3.2}
        />
      </svg>
      <div className="sh-lat-meta">最近 60 秒 · 每秒采样</div>
    </div>
  );
}
