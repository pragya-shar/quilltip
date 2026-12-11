'use client'

import { useEffect, useState } from 'react'
import { qrMatrix, qrPath, QR_QUIET_ZONE } from './qrMatrix'
import './qrCode.css'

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
    matrix: ReturnType<typeof qrMatrix>
  } | null>(null)
  useEffect(() => {
    let active = true
    void import('qrcode')
      .then(({ default: encoder }) => {
        if (active)
          setCode({
            value,
            mark,
            matrix: qrMatrix(encoder.create, value, !!mark),
          })
      })
      .catch(() => {
        // An address is still shareable if the image cannot be drawn.
      })
    return () => {
      active = false
    }
  }, [value, mark])

  if (code?.value !== value || code.mark !== mark)
    return <div className="qt-qr-code" aria-hidden="true" />

  const { modules, mark: window } = code.matrix
  const span = modules.size + QR_QUIET_ZONE * 2
  const start = window ? window.start + QR_QUIET_ZONE : 0
  return (
    <svg
      className="qt-qr-code"
      viewBox={`0 0 ${span} ${span}`}
      role="img"
      aria-label={label}
    >
      <rect className="qt-qr-code__paper" width={span} height={span} />
      <path d={qrPath(modules)} shapeRendering="crispEdges" />
      {window && mark ? (
        <>
          <rect
            className="qt-qr-code__paper"
            x={start}
            y={start}
            width={window.side}
            height={window.side}
            shapeRendering="crispEdges"
          />
          {/* The centre mark is fixed same-origin artwork. */}
          {/* eslint-disable-next-line no-restricted-syntax */}
          <image
            href="/images/quilltip-logo.png"
            x={start + window.margin}
            y={start + window.margin}
            width={window.side - window.margin * 2}
            height={window.side - window.margin * 2}
          />
        </>
      ) : null}
    </svg>
  )
}
