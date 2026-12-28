import React, { useEffect, useRef } from 'react'
import { X } from 'lucide-react'

/** Dialog that closes on Escape or a click outside, and gives focus back afterwards. */
export default function Modal({ title, onClose, children, wide = false }) {
    const ref = useRef(null)
    const closeRef = useRef(onClose)
    closeRef.current = onClose

    useEffect(() => {
        const dialog = ref.current
        dialog.showModal()
        const onCancel = (e) => { e.preventDefault(); closeRef.current() }
        dialog.addEventListener('cancel', onCancel)
        return () => {
            dialog.removeEventListener('cancel', onCancel)
            dialog.close()
        }
    }, [])

    return (
        <dialog
            ref={ref}
            className={`modal ${wide ? 'modal-wide' : ''}`}
            aria-label={title}
            onMouseDown={e => { if (e.target === ref.current) onClose() }}
        >
            <div className="modal-body">
                <header className="modal-head">
                    <h2>{title}</h2>
                    <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
                </header>
                {children}
            </div>
        </dialog>
    )
}
