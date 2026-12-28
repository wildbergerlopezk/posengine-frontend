type Point = [number, number, number]

const iso = ([x, y, z]: Point) =>
  `${((x - y) * 0.866).toFixed(1)},${((x + y) * 0.5 - z).toFixed(1)}`

const path = (points: Point[], close = true) =>
  `M${points.map(iso).join("L")}${close ? "Z" : ""}`

function Box({ x, y, z = 0, w, d, h }: Record<"x" | "y" | "w" | "d" | "h", number> & { z?: number }) {
  const X = x + w, Y = y + d, Z = z + h
  return (
    <>
      <path d={path([[x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]])} />
      <path d={path([[x, Y, Z], [X, Y, Z], [X, Y, z], [x, Y, z]])} />
      <path d={path([[X, y, Z], [X, Y, Z], [X, Y, z], [X, y, z]])} />
    </>
  )
}

interface Props {
  digits: number
  locked: boolean
  className?: string
}

export function PinIllustration({ digits, locked, className }: Props) {
  const grid = [-60, -15, 30, 75, 120, 165, 210]
  const rows = [-90, -45, 0, 45, 90, 135, 180, 225, 270]
  const lift = locked ? 0 : 22 // el candado abierto levanta el arco

  return (
    <svg
      viewBox="-290 -170 560 420"
      className={className}
      fill="color-mix(in srgb, var(--color-primary) 10%, var(--color-background))"
      stroke="var(--color-primary)"
      strokeWidth="1.3"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <g opacity="0.15" fill="none">
        {grid.map((x) => <path key={x} d={path([[x, -90, 0], [x, 270, 0]], false)} />)}
        {rows.map((y) => <path key={y} d={path([[-60, y, 0], [210, y, 0]], false)} />)}
      </g>

      {/* Candado */}
      <path
        fill="none"
        strokeWidth="7"
        d={path([
          [58, -45, 75], [58, -45, 105 + lift], [66, -45, 119 + lift],
          [84, -45, 119 + lift], [92, -45, 105 + lift], [92, -45, locked ? 75 : 105],
        ], false)}
      />
      <Box x={40} y={-55} w={70} d={20} h={75} />
      <path strokeWidth="5" d={path([[75, -35, 44], [75, -35, 28]], false)} />

      {/* Teclado */}
      <Box x={0} y={0} w={150} d={210} h={22} />
      <path d={path([[15, 14, 22], [135, 14, 22], [135, 52, 22], [15, 52, 22]])} />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <circle
          key={i}
          cx={30 + i * 18}
          cy={33}
          r="5"
          transform="translate(0 -22) matrix(0.866 0.5 -0.866 0.5 0 0)"
          fill={i < digits ? "var(--color-primary)" : "none"}
        />
      ))}
      {[66, 100, 134, 168].map((y) =>
        [15, 58, 101].map((x) => <Box key={`${x}-${y}`} x={x} y={y} z={22} w={34} d={25} h={8} />)
      )}
    </svg>
  )
}
