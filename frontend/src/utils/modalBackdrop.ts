import type React from "react";

export function handleBackdropPointerDown(e: React.PointerEvent<HTMLElement>) {
  e.currentTarget.dataset.backdropDown = e.target === e.currentTarget ? "1" : "0";
}

export function createBackdropClickHandler(onClose: () => void) {
  return (e: React.MouseEvent<HTMLElement>) => {
    const startedOnBackdrop = e.currentTarget.dataset.backdropDown === "1";
    delete e.currentTarget.dataset.backdropDown;
    if (startedOnBackdrop && e.target === e.currentTarget) {
      onClose();
    }
  };
}
