import React, { useState, useEffect, useMemo } from 'react';
import { getImageCandidates } from '../utils/mediaUrl';

interface SmartImageProps {
  src?: string | null;
  fallbackSrc?: string | null;
  alt: string;
  className?: string;
  eager?: boolean;
  fallback?: React.ReactNode;
  onStatusChange?: (status: 'empty' | 'loading' | 'loaded' | 'error') => void;
}

const REFERRER_POLICIES: React.HTMLAttributeReferrerPolicy[] = [
  'no-referrer',
  'strict-origin-when-cross-origin',
];

/**
 * Resilient image component that normalizes share URLs, retries alternate
 * referrer policies if a host blocks empty/strict referers, falls back to a
 * secondary URL (e.g. backdrop -> poster or poster -> backdrop), and renders
 * a clean fallback element if all candidates fail.
 */
export const SmartImage: React.FC<SmartImageProps> = ({
  src,
  fallbackSrc,
  alt,
  className = '',
  eager = false,
  fallback = null,
  onStatusChange,
}) => {
  const candidates = useMemo(
    () => getImageCandidates(src, fallbackSrc),
    [src, fallbackSrc]
  );

  // Each candidate URL is tried with each referrer policy in REFERRER_POLICIES
  const totalAttempts = candidates.length * REFERRER_POLICIES.length;
  const [attemptIndex, setAttemptIndex] = useState(0);

  useEffect(() => {
    setAttemptIndex(0);
    if (candidates.length === 0) {
      onStatusChange?.('empty');
    } else {
      onStatusChange?.('loading');
    }
  }, [src, fallbackSrc, candidates.length]);

  if (candidates.length === 0 || attemptIndex >= totalAttempts) {
    return <>{fallback}</>;
  }

  const candidateIdx = Math.floor(attemptIndex / REFERRER_POLICIES.length);
  const policyIdx = attemptIndex % REFERRER_POLICIES.length;
  const activeUrl = candidates[candidateIdx];
  const activePolicy = REFERRER_POLICIES[policyIdx];

  return (
    <img
      src={activeUrl}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy={activePolicy}
      onLoad={() => {
        onStatusChange?.('loaded');
      }}
      onError={() => {
        const next = attemptIndex + 1;
        setAttemptIndex(next);
        if (next >= totalAttempts) {
          onStatusChange?.('error');
        }
      }}
      className={className}
    />
  );
};
