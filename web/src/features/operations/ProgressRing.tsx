// Кольцо прогресса: определённое — дуга с числами рядом; идущее без
// процентов — вращающийся сектор (12.11). Без анимации при системной
// настройке уменьшения движения.

const SIZE = 28
const STROKE = 3
const RADIUS = (SIZE - STROKE) / 2
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

export function ProgressRing({
  ratio,
  indeterminate,
}: {
  /** 0..1 — доля выполнения; с числами в строке рядом */
  ratio: number | null
  indeterminate?: boolean
}) {
  const clamped = ratio === null ? null : Math.min(1, Math.max(0, ratio))
  return (
    <svg
      className="sbx-ring"
      data-indeterminate={indeterminate ? 'true' : undefined}
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="none"
        stroke="var(--border-subtle, #e6e6e9)"
        strokeWidth={STROKE}
      />
      {clamped !== null ? (
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - clamped)}
        />
      ) : indeterminate ? (
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE * 0.25}
          strokeDashoffset={CIRCUMFERENCE * 0.1}
        />
      ) : null}
    </svg>
  )
}
