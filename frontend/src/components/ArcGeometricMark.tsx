import React from 'react';

export interface ArcGeometricMarkProps {
  className?: string;
  size?: number;
}

/**
 * Exact Phase 6.3 ARC Botanical Intelligence geometric logo mark.
 */
export const ArcGeometricMark: React.FC<ArcGeometricMarkProps> = ({
  className = '',
  size,
}) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className ? `logo ${className}` : 'logo'}
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="14" pathLength={100} transform="rotate(81 16 16)" />
      <path d="M9.5 24 16 8l6.5 16M12.2 18.5h7.6" />
    </svg>
  );
};
