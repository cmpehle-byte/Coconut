import { useStore } from '../state/store';

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const errorToast = useStore((s) => s.errorToast);
  return (
    <>
      <div className="toasts">
        {toasts.map((t) => (
          <div className="toast" key={t.id}>
            <span className="avatar">{t.avatar}</span>
            <div>
              <div className="t-name">{t.name}</div>
              <div>{t.line}</div>
            </div>
          </div>
        ))}
      </div>
      {errorToast && <div className="error-toast">⚠ {errorToast}</div>}
    </>
  );
}
