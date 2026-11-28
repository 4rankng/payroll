import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { LegacyPaymentHistoryRedirect } from "./LegacyPaymentHistoryRedirect";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

describe("LegacyPaymentHistoryRedirect", () => {
  it("moves legacy role-branded URLs to the canonical path keeping the query", () => {
    render(
      <MemoryRouter initialEntries={["/partner/timesheet/payment-history?ky=3&month=2026-07"]}>
        <Routes>
          <Route path="/partner/timesheet/payment-history" element={<LegacyPaymentHistoryRedirect />} />
          <Route path="/payment-history" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("location")).toHaveTextContent("/payment-history?ky=3&month=2026-07");
  });
});
