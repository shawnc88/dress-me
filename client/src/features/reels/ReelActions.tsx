import { motion } from 'framer-motion';
import { Heart, MessageCircle, Share2, Gift } from 'lucide-react';

interface ReelActionsProps {
  liked: boolean;
  likesCount: number;
  commentsCount: number;
  sharesCount: number;
  onLike: () => void;
  onComment: () => void;
  onShare: () => void;
  onFollow: () => void;
  showFollow?: boolean;
  /** Omitted when this creator can't receive gifts — the rail then has no Gift rung. */
  onGift?: () => void;
  /** Only rendered when the reel payload actually carries a gift total. */
  giftCount?: number;
}

function formatCount(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

export function ReelActions({ liked, likesCount, commentsCount, sharesCount, onLike, onComment, onShare, onGift, giftCount }: ReelActionsProps) {
  return (
    <div className="flex flex-col items-center gap-5">
      {/* Like — min 44px tap target, glimmer on touch */}
      <motion.button
        whileTap={{ scale: 1.4 }}
        transition={{ type: 'spring', stiffness: 500, damping: 15 }}
        onClick={onLike}
        className="flex flex-col items-center gap-1 min-w-[44px] min-h-[44px] justify-center glimmer rounded-2xl overflow-hidden"
        aria-label="Like"
      >
        <motion.div
          animate={liked ? { scale: [1, 1.3, 1] } : {}}
          transition={{ duration: 0.3 }}
        >
          <Heart className={`w-7 h-7 ${liked ? 'fill-live text-live drop-shadow-[0_0_8px_rgba(255,48,64,0.7)]' : 'text-white'}`} />
        </motion.div>
        <motion.span
          key={likesCount}
          initial={{ y: -4, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          className="text-[11px] text-primary font-semibold"
        >
          {formatCount(likesCount)}
        </motion.span>
      </motion.button>

      {/* Comment — glimmer on touch */}
      <motion.button
        whileTap={{ scale: 0.8 }}
        onClick={onComment}
        className="flex flex-col items-center gap-1 min-w-[44px] min-h-[44px] justify-center glimmer rounded-2xl overflow-hidden"
        aria-label="Comments"
      >
        <MessageCircle className="w-7 h-7 text-accent-cyan" />
        <span className="text-[11px] text-primary font-semibold">{formatCount(commentsCount)}</span>
      </motion.button>

      {/* Share — glimmer on touch */}
      <motion.button
        whileTap={{ scale: 0.8 }}
        onClick={onShare}
        className="flex flex-col items-center gap-1 min-w-[44px] min-h-[44px] justify-center glimmer rounded-2xl overflow-hidden"
        aria-label="Share"
      >
        <Share2 className="w-6 h-6 text-accent-green" />
        <span className="text-[11px] text-primary font-semibold">{formatCount(sharesCount)}</span>
      </motion.button>

      {/* Gift — sends to the creator whether or not they're live */}
      {onGift && (
        <motion.button
          whileTap={{ scale: 0.8 }}
          onClick={onGift}
          className="flex flex-col items-center gap-1 min-w-[44px] min-h-[44px] justify-center glimmer rounded-2xl overflow-hidden"
          aria-label="Send a gift"
        >
          <Gift className="w-6 h-6 text-accent-amber" />
          {typeof giftCount === 'number' && (
            <span className="text-[11px] text-primary font-semibold">{formatCount(giftCount)}</span>
          )}
        </motion.button>
      )}
    </div>
  );
}
