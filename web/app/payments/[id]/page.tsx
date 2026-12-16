import { Suspense } from "react";
import Trail from "./trail";

// The payment number is only known when the page is requested, so the client part loads inside a boundary.
export default function PaymentPage() {
  return <Suspense fallback={null}><Trail /></Suspense>;
}
