export const APP_NAME = 'Prüfkompass';

export function LogoMark({ className }: { className?: string }) {
  return <img src="/icon.svg" className={className ?? 'size-6'} alt="" width="32" height="32" />;
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ''}`}>
      <LogoMark />
      <span className="text-[15px] font-semibold tracking-[-0.01em]">{APP_NAME}</span>
    </span>
  );
}
