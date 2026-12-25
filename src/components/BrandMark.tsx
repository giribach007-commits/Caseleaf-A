interface BrandMarkProps {
  className?: string;
}

export function BrandMark({ className = 'w-6 h-6' }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M14 3.2C8.4 6.1 5.2 11.4 5.2 16.9C5.2 21.1 8.8 24.4 14 24.8C19.2 24.4 22.8 21.1 22.8 16.9C22.8 11.4 19.6 6.1 14 3.2Z"
        stroke="#C5A059"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M14 4.2V24.6" stroke="#C5A059" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M14 11.5L19.1 8.8" stroke="#C5A059" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M14 16L8.7 13.1" stroke="#C5A059" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M14 19.8L18.7 17.3" stroke="#C5A059" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}
