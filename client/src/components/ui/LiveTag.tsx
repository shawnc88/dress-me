/** "Live", white on red. Always the word, never colour alone. Only for a show that is live now. */
export function LiveTag({ className = '' }: { className?: string }) {
  return (
    <span className={`live-tag inline-flex h-[22px] flex-none items-center rounded-[7px] bg-live px-2 text-[13px] font-bold leading-none text-[#fff] ${className}`}>
      Live
    </span>
  );
}
