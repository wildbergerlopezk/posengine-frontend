type Point = [number, number, number]

// Proyección isométrica: x baja a la derecha, y baja a la izquierda, z sube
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

export function ErrorIllustration({ code, className }: { code: string; className?: string }) {
  const broken = code === "503"
  const [tx, ty] = iso([155, 88, 93]).split(",")
  const grid = [0, 45, 90, 135, 180, 225, 270]

  return (
    <svg
      viewBox="-240 -200 485 480"
      className={className}
      fill="color-mix(in srgb, var(--color-primary) 10%, var(--color-background))"
      stroke="var(--color-primary)"
      strokeWidth="1.3"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {/* Piso */}
      <g opacity="0.15">
        {grid.map((n) => (
          <path key={n} d={path([[n, 0, 0], [n, 270, 0]], false) + path([[0, n, 0], [270, n, 0]], false)} />
        ))}
      </g>

      {/* Servidor */}
      <Box x={0} y={0} w={60} d={60} h={190} />
      {[20, 46, 72, 98, 124, 150].map((z) => (
        <path key={z} d={path([[8, 60, z], [52, 60, z], [52, 60, z + 18], [8, 60, z + 18]]) + path([[40, 60, z + 9], [45, 60, z + 9]], false)} />
      ))}

      {/* Cable: cortado cuando el servicio no está disponible */}
      <g fill="none" strokeWidth="2.5">
        {broken ? (
          <>
            <path d={path([[30, 60, 0], [30, 100, 0]], false)} />
            <path d={path([[60, 115, 0], [100, 115, 0]], false)} />
            <path strokeWidth="1.5" d={path([[36, 112, 4], [36, 112, 20]], false) + path([[48, 116, 4], [58, 110, 18]], false) + path([[30, 118, 4], [20, 126, 16]], false)} />
          </>
        ) : (
          <path d={path([[30, 60, 0], [30, 115, 0], [100, 115, 0]], false)} />
        )}
      </g>

      {/* Cajón de dinero */}
      <Box x={100} y={60} w={110} d={100} h={28} />
      <path d={path([[110, 160, 8], [200, 160, 8], [200, 160, 20], [110, 160, 20]]) + path([[145, 160, 14], [165, 160, 14]], false)} />

      {/* Monitor */}
      <Box x={148} y={78} z={28} w={14} d={8} h={26} />
      <Box x={105} y={80} z={54} w={100} d={8} h={78} />
      <path d={path([[111, 88, 60], [199, 88, 60], [199, 88, 126], [111, 88, 126]])} />
      <text
        transform={`matrix(0.866 0.5 0 1 ${tx} ${ty})`}
        textAnchor="middle"
        dominantBaseline="central"
        fill="var(--color-primary)"
        stroke="none"
        fontSize="30"
        fontWeight="600"
      >
        {code}
      </text>

      {/* Impresora de tickets */}
      <Box x={222} y={90} w={48} d={55} h={34} />
      <path d={path([[228, 115, 34], [264, 115, 34], [264, 115, 84], [228, 115, 84]])} />
      <path opacity="0.6" d={[72, 62, 52].map((z) => path([[234, 115, z], [256, 115, z]], false)).join("")} />

      {/* Teclado */}
      <Box x={110} y={185} w={95} d={36} h={8} />
      <path opacity="0.6" d={[195, 203, 211].map((y) => path([[118, y, 8], [197, y, 8]], false)).join("")} />
    </svg>
  )
}
