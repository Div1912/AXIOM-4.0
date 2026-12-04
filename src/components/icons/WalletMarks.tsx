import React from "react";

export function HashPackMark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="28" height="28" rx="6" fill="#2A2648" />
      <path
        d="M8.5 7.5H11.5V12.5H16.5V7.5H19.5V20.5H16.5V15.5H11.5V20.5H8.5V7.5Z"
        fill="#A495FF"
      />
    </svg>
  );
}

export function KabilaMark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="28" height="28" rx="6" fill="#1E2823" />
      <path
        d="M8.5 7.5H11.5V13.2L16.6 7.5H20.2L14.5 13.8L20.4 20.5H16.7L11.5 14.5V20.5H8.5V7.5Z"
        fill="#D0F59A"
      />
    </svg>
  );
}

export function MetaMaskMark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="28" height="28" rx="6" fill="#261D17" />
      <path
        d="M21.5 6.5L15.6 10.9L16.7 8.3L21.5 6.5Z"
        fill="#E17726"
      />
      <path
        d="M6.5 6.5L12.3 10.95L11.3 8.3L6.5 6.5Z"
        fill="#E27625"
      />
      <path
        d="M19.3 17.8L17.7 20.3L21.1 21.2L22.1 17.9L19.3 17.8Z"
        fill="#E27625"
      />
      <path
        d="M5.9 17.9L6.9 21.2L10.3 20.3L8.7 17.8L5.9 17.9Z"
        fill="#E27625"
      />
      <path
        d="M10.1 13.3L9.1 14.8L12.5 15L12.4 11.3L10.1 13.3Z"
        fill="#E27625"
      />
      <path
        d="M17.9 13.3L15.6 11.25L15.5 15L18.9 14.8L17.9 13.3Z"
        fill="#E27625"
      />
      <path
        d="M10.3 20.3L12.3 19.3L10.6 17.9L10.3 20.3Z"
        fill="#E27625"
      />
      <path
        d="M15.7 19.3L17.7 20.3L17.4 17.9L15.7 19.3Z"
        fill="#E27625"
      />
    </svg>
  );
}

export function WalletConnectMark({
  className = "h-6 w-6",
}: {
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="28" height="28" rx="6" fill="#19283B" />
      <path
        d="M9.1 11.4C11.8 8.75 16.2 8.75 18.9 11.4L19.2 11.7C19.35 11.85 19.35 12.1 19.2 12.25L18.1 13.32C18.02 13.4 17.9 13.4 17.82 13.32L17.38 12.88C15.52 11.06 12.48 11.06 10.62 12.88L10.14 13.35C10.06 13.43 9.94 13.43 9.86 13.35L8.76 12.28C8.61 12.13 8.61 11.88 8.76 11.73L9.1 11.4ZM21.2 13.65L22.18 14.61C22.33 14.76 22.33 15.01 22.18 15.16L17.76 19.49C17.61 19.64 17.36 19.64 17.21 19.49L14.07 16.41C14.03 16.37 13.97 16.37 13.93 16.41L10.79 19.49C10.64 19.64 10.39 19.64 10.24 19.49L5.82 15.16C5.67 15.01 5.67 14.76 5.82 14.61L6.8 13.65C6.95 13.5 7.2 13.5 7.35 13.65L10.49 16.73C10.53 16.77 10.59 16.77 10.63 16.73L13.77 13.65C13.92 13.5 14.17 13.5 14.32 13.65L17.46 16.73C17.5 16.77 17.56 16.77 17.6 16.73L20.74 13.65C20.89 13.5 21.14 13.5 21.29 13.65H21.2Z"
        fill="#3B99FC"
      />
    </svg>
  );
}
