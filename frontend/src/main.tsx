import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import "./index.css";
import { FeedbackProvider } from "./components/ui/FeedbackProvider";

const KioskPage = lazy(() => import("./pages/KioskPage"));
const DisplayBoardPage = lazy(() => import("./pages/DisplayBoardPage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const SharePage = lazy(() => import("./pages/SharePage"));
const InquiryPage = lazy(() => import("./pages/InquiryPage"));

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <FeedbackProvider>
      <BrowserRouter>
        <Suspense
          fallback={
            <div className="min-h-dvh bg-stone-100 flex items-center justify-center text-sm text-stone-500">
              불러오는 중...
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<KioskPage />} />
            <Route path="/share" element={<SharePage />} />
            <Route path="/inquiry" element={<InquiryPage />} />
            <Route path="/display" element={<DisplayBoardPage />} />
            <Route path="/admin/*" element={<AdminPage />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </FeedbackProvider>
  </StrictMode>
);
