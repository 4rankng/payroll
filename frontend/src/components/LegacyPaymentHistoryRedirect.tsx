import { Navigate, useLocation } from "react-router-dom";

/** Legacy role-branded payment-history URLs land on the canonical shared path
 * with their query intact so bookmarks like ?ky=3 keep working. */
export function LegacyPaymentHistoryRedirect() {
  const location = useLocation();
  return <Navigate to={`/payment-history${location.search}`} replace />;
}
