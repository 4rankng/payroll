package bank

import "testing"

// OnePay statements export the beneficiary bank under the legacy
// LienVietPostBank name, while the banks table stores the renamed
// LPBank branch_name. The OnePay fee import resolves report values
// through MapName, so every legacy spelling must map to the exact
// branch_name in the database (SWIFT LVBKVNVX).
func TestMapNameLegacyLienVietPostBank(t *testing.T) {
	const lpbBranchName = "Ngân hàng Thương mại Cổ phần Lộc Phát Việt Nam (LPB)"

	for _, in := range []string{
		"LIENVIETPOSTBANK",
		"LIENVIET",
		"LIEN VIET POST BANK", // spacing is normalized away
		"LienVietPostBank",
		"LPB",
		"LPBANK",
	} {
		if got := MapName(in); got != lpbBranchName {
			t.Errorf("MapName(%q) = %q, want %q", in, got, lpbBranchName)
		}
	}

	// No keyword hit: pass through untouched.
	if got := MapName("GENAUTHORIZE"); got != "GENAUTHORIZE" {
		t.Errorf("MapName passthrough = %q, want unchanged", got)
	}
}
