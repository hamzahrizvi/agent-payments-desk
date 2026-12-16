import { Suspense } from "react";
import Trail from "./trail";

// The payment id is only known when the page is requested, so the client part loads inside a boundary.
export default function PaymentPage() {
  return (
    <Suspense fallback={<p className="muted">Loading the trail…</p>}>
      <Trail />
    </Suspense>
  );
}
