import { useCallback } from 'react';
import { useStageStore } from './stageStore';

/**
 * Scene time in ms since the play started. Honors the lab's freeze so a
 * headless screenshot can stop every scene on the same frame.
 */
export function useSceneTime(startedAt: number): () => number {
  const freezeAt = useStageStore((s) => s.freezeAt);
  return useCallback(() => {
    if (freezeAt !== null) return freezeAt;
    return performance.now() - startedAt;
  }, [freezeAt, startedAt]);
}
