'use client'

import { useEffect, useState } from 'react'
import { qrMatrix, qrPath, QR_QUIET_ZONE } from './qrMatrix'
import './qrCode.css'

type Matrix = ReturnType<typeof qrMatrix>

/** One scannable image, with an unbroken four-module quiet zone. */
export function QrCode({
  value,
  label,
  mark,
}: {
  value: string
  label: string
  mark?: boolean
}) {
  const [code, setCode] = useState<{
    value: string
    mark: boolean | undefined
    matrix: { plain: Matrix; marked?: Matrix } | null
  } | null>(null)
  const [markReady, setMarkReady] = useState(false)
  useEffect(() => {
    let active = true
    void import('qrcode')
      .then(({ default: encoder }) => {
        if (!active) return
        const matrix = qrMatrix(encoder.create, value, !!mark)
        const plain = matrix.mark
          ? qrMatrix(encoder.create, value, false)
          : matrix
        setCode({
          value,
          mark,
          matrix: { plain, marked: matrix.mark ? matrix : undefined },
        })
      })
      .catch(() => {
        if (active) setCode({ value, mark, matrix: null })
      })
    return () => {
      active = false
    }
  }, [value, mark])

  if (code?.value !== value || code.mark !== mark)
    return <div className="qt-qr-card" aria-hidden="true" />
  if (!code.matrix)
    return (
      <div className="qt-qr-card" role="status">
        QR code unavailable
      </div>
    )

  const { plain, marked } = code.matrix
  const { modules } = markReady && marked ? marked : plain
  const window = marked?.mark
  const span = modules.size + QR_QUIET_ZONE * 2
  const start = window ? window.start + QR_QUIET_ZONE : 0
  return (
    <div className="qt-qr-card">
      <svg
        className="qt-qr-code"
        viewBox={`0 0 ${span} ${span}`}
        role="img"
        aria-label={label}
      >
        <rect className="qt-qr-code__paper" width={span} height={span} />
        <path d={qrPath(modules)} shapeRendering="crispEdges" />
        {window && markReady && (
          <rect
            className="qt-qr-code__paper"
            x={start}
            y={start}
            width={window.side}
            height={window.side}
            shapeRendering="crispEdges"
          />
        )}
        {window && (
          // eslint-disable-next-line no-restricted-syntax
          <image
            href="/images/quilltip-logo.png"
            opacity={markReady ? 1 : 0}
            onLoad={() => setMarkReady(true)}
            onError={() => setMarkReady(false)}
            x={start + window.margin}
            y={start + window.margin}
            width={window.side - window.margin * 2}
            height={window.side - window.margin * 2}
          />
        )}
      </svg>
    </div>
  )
}
