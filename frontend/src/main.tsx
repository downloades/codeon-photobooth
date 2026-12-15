import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import "./index.css";
import { FeedbackProvider } from "./components/ui/FeedbackProvider";
import KioskPage from "./pages/KioskPage";
import DisplayBoardPage from "./pages/DisplayBoardPage";
import AdminPage from "./pages/AdminPage";
import SharePage from "./pages/SharePage";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <FeedbackProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<KioskPage />} />
          <Route path="/share" element={<SharePage />} />
          <Route path="/display" element={<DisplayBoardPage />} />
          <Route path="/admin/*" element={<AdminPage />} />
        </Routes>
      </BrowserRouter>
    </FeedbackProvider>
  </StrictMode>
);
