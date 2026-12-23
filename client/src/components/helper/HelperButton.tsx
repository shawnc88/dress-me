import { Mic } from 'lucide-react';

/** The way in: one wide key with a microphone. */
export function HelperButton({ onClick }: { onClick: () => void }) {
  return (
    <div className="px-4 pt-3">
      <button type="button" onClick={onClick} className="no-select flex min-h-[64px] w-full items-center gap-3 rounded-2xl bg-[#F7F5FA] py-2 pl-2 pr-4 text-left text-[#07060E] transition-opacity duration-[90ms] active:opacity-85">
        <span aria-hidden className="grid h-12 w-12 flex-none place-items-center rounded-full bg-[#07060E] text-[#F7F5FA]"><Mic className="h-6 w-6" strokeWidth={2} /></span>
        <span className="min-w-0">
          <span className="t-name block">Say what you need</span>
          <span className="block text-body">Shows, going live and money</span>
        </span>
      </button>
    </div>
  );
}
