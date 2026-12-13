export function BrainMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={className}>
      <rect x="5" y="4" width="19" height="24" rx="3.5" stroke="currentColor" strokeWidth="2" />
      <path d="M24 8h2.5a1.5 1.5 0 0 1 1.5 1.5V13h-4" fill="currentColor" />
      <path d="M24 16h2.5a1.5 1.5 0 0 1 1.5 1.5V21h-4" fill="currentColor" opacity=".45" />
      <path d="M10 11h8M10 16h8M10 21h5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
