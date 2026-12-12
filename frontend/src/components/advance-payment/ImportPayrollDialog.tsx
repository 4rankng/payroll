import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogNavyHeader,
  DialogFooter,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { FileDropZone } from "./FileDropZone";
import { useImportFlexTemplate } from "@/hooks/api/useAdvancePayments";
import { useSettingByKey } from "@/hooks/api/useSettings";
import { FILE_LIMITS } from "@/config/api.config";
import { formatMonthDisplay } from "@/utils/advancePaymentHelpers";
import { getErrorMessage } from "@/utils/error-handler";
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  FileSpreadsheet,
  FolderKanban,
  Link,
  Loader2,
  Users,
  Wallet,
  XCircle,
} from "lucide-react";
import type { ImportJobStatus, ImportJobStatusResponse } from "@/types/api/advance-payment.types";
interface ImportPayrollDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Day of month new advance requests are refused (admin-configured, bounds
 * 2-15). Mirrors `domain.DefaultAdvanceRequestStopDay`; the settings row
 * `advance_request_stop_day` overrides it. */
const DEFAULT_ADVANCE_REQUEST_STOP_DAY = 9;

function parseRequestStopDay(raw: string | undefined): number {
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 2 && parsed <= 15
    ? parsed
    : DEFAULT_ADVANCE_REQUEST_STOP_DAY;
}

/** Generate month options for the salary period. Payroll for a month is
 * imported early in the following month, so while the request tail is open
 * (day < advance_request_stop_day) the previous month's table is still
 * needed: the window is [previous, current] (default = previous). From the
 * stop day onward only [current] remains — the next month is never offered. */
export function getMonthOptions(
  stopDay: number,
  now: Date = new Date(),
): Array<{ value: string; label: string; isCurrent: boolean }> {
  const startOffset = now.getDate() < stopDay ? -1 : 0;
  const offsets = startOffset === -1 ? [-1, 0] : [0];
  return offsets.map((offset) => {
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = `Tháng ${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
    return { value, label, isCurrent: offset === 0 };
  });
}

function validateFlexPayFile(file: File): string | null {
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    return "File phải có định dạng .xlsx";
  }
  if (file.size === 0) {
    return "File Excel trống (0 byte)";
  }
  if (file.size > FILE_LIMITS.excel.maxSize) {
    const maxMb = Math.round(FILE_LIMITS.excel.maxSize / 1024 / 1024);
    return `File vượt quá giới hạn dung lượng (tối đa ${maxMb}MB)`;
  }
  return null;
}

export function ImportPayrollDialog({ open, onOpenChange }: ImportPayrollDialogProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importProgress, setImportProgress] = useState<number>(0);
  const [importStatus, setImportStatus] = useState<ImportJobStatus | null>(null);
  const [importResult, setImportResult] = useState<ImportJobStatusResponse | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [forceReprocess, setForceReprocess] = useState(false);

  // The request tail length is Admin-configurable; the import window follows
  // it so the previous month stays importable while requests are still open.
  const { data: stopDaySetting } = useSettingByKey("advance_request_stop_day");
  const stopDay = useMemo(() => parseRequestStopDay(stopDaySetting?.value), [stopDaySetting]);

  const monthOptions = useMemo(() => getMonthOptions(stopDay), [stopDay]);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => monthOptions[0].value);
  // The default month may shift once the settings row arrives; follow it
  // until the admin picks a month manually.
  const manualMonthRef = useRef(false);
  useEffect(() => {
    if (!manualMonthRef.current) setSelectedMonth(monthOptions[0].value);
  }, [monthOptions]);

  const importTemplateMutation = useImportFlexTemplate({
    onProgress: (percentage) => setImportProgress(percentage),
    onStatusChange: (status) => setImportStatus(status),
  });

  const resetState = useCallback(() => {
    setSelectedFile(null);
    setImportProgress(0);
    setImportStatus(null);
    setImportResult(null);
    setImportError(null);
    setForceReprocess(false);
    setSelectedMonth(monthOptions[0].value);
  }, [monthOptions]);

  const handleFileChange = useCallback((file: File | null) => {
    setImportError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validationError = validateFlexPayFile(file);
    if (validationError) {
      setSelectedFile(null);
      setImportError(validationError);
      return;
    }
    setSelectedFile(file);
  }, []);

  const handleImport = useCallback(() => {
    if (!selectedFile) return;
    const validationError = validateFlexPayFile(selectedFile);
    if (validationError) {
      setImportError(validationError);
      return;
    }
    setImportProgress(0);
    setImportStatus("pending");
    setImportResult(null);
    setImportError(null);
    const formData = new FormData();
    formData.append("file", selectedFile);
    formData.append("force_reprocess", String(forceReprocess));
    formData.append("forMonth", selectedMonth);
    importTemplateMutation.mutate(formData, {
      onSuccess: (response) => {
        setImportResult(response);
      },
      onError: (error) => {
        setImportStatus("failed");
        setImportError(getErrorMessage(error));
      },
    });
  }, [selectedFile, forceReprocess, selectedMonth, importTemplateMutation]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        if (importTemplateMutation.isPending) return;
        resetState();
      }
      onOpenChange(nextOpen);
    },
    [importTemplateMutation.isPending, onOpenChange, resetState],
  );

  const handleClose = useCallback(() => {
    handleOpenChange(false);
  }, [handleOpenChange]);
  const statusLabel = importStatus === "pending"
    ? "Đang chờ xử lý..."
    : importStatus === "processing"
      ? "Đang xử lý..."
      : "Đang nhập...";

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md gap-0 overflow-hidden" contentPadding="none" hideCloseButton>
        <DialogNavyHeader
          title="Nhập bảng lương"
          description="Nhập file Excel chứa thông tin ứng lương"
        />

        {/* Result state */}
        {importResult ? (
          (() => {
            const rowErrors = importResult.result?.errors ?? [];
            const errorCount = importResult.result?.errorCount ?? rowErrors.length;
            const hasRowErrors = errorCount > 0;
            const succeededCount =
              (importResult.result?.employeesCreated ?? 0) +
              (importResult.result?.employeesSkipped ?? 0) +
              (importResult.result?.advancePaymentsCreated ?? 0);
            const allFailed = hasRowErrors && succeededCount === 0;

            return (
              <>
                <div className="px-5 py-6 flex flex-col items-center gap-4 max-h-[75dvh] overflow-y-auto">
                  <div
                    className={
                      allFailed
                        ? "flex items-center justify-center w-14 h-14 rounded-full bg-destructive/10"
                        : hasRowErrors
                          ? "flex items-center justify-center w-14 h-14 rounded-full bg-amber-100 dark:bg-amber-900/30"
                          : "flex items-center justify-center w-14 h-14 rounded-full bg-green-100 dark:bg-green-900/30"
                    }
                  >
                    {allFailed ? (
                      <XCircle className="w-7 h-7 text-destructive" />
                    ) : hasRowErrors ? (
                      <AlertCircle className="w-7 h-7 text-amber-700 dark:text-amber-400" />
                    ) : (
                      <CheckCircle2 className="w-7 h-7 text-green-700 dark:text-green-400" />
                    )}
                  </div>
                  <div className="text-center space-y-1">
                    <p className="font-semibold text-base">
                      {allFailed
                        ? "Nhập file thất bại"
                        : hasRowErrors
                          ? `Nhập file hoàn tất với ${errorCount} dòng lỗi`
                          : "Nhập file thành công!"}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {importResult.filename} · {formatMonthDisplay(importResult.forMonth)}
                    </p>
                  </div>
                  <div className="w-full rounded-xl border bg-muted/30 px-4 py-3 space-y-3">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Tổng số dòng</span>
                      <span className="font-semibold tabular-nums">{importResult.processedRows} / {importResult.totalRows}</span>
                    </div>
                    {importResult.result && (
                      <>
                        <div className="border-t border-dashed border-border/50" />
                        <div className="grid grid-cols-2 gap-2">
                          <div className="flex items-center gap-2 text-sm">
                            <Users className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            <span className="text-muted-foreground">Nhân viên mới</span>
                            <span className="ml-auto font-semibold tabular-nums text-green-700 dark:text-green-400">
                              +{importResult.result.employeesCreated}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Users className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            <span className="text-muted-foreground">Đã có</span>
                            <span className="ml-auto font-semibold tabular-nums text-muted-foreground">
                              {importResult.result.employeesSkipped}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <FolderKanban className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            <span className="text-muted-foreground">Dự án mới</span>
                            <span className="ml-auto font-semibold tabular-nums text-green-700 dark:text-green-400">
                              +{importResult.result.projectsCreated}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <FolderKanban className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            <span className="text-muted-foreground">Đã có</span>
                            <span className="ml-auto font-semibold tabular-nums text-muted-foreground">
                              {importResult.result.projectsSkipped}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Link className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            <span className="text-muted-foreground">Phân công mới</span>
                            <span className="ml-auto font-semibold tabular-nums text-green-700 dark:text-green-400">
                              +{importResult.result.assignmentsCreated}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Link className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            <span className="text-muted-foreground">Đã có</span>
                            <span className="ml-auto font-semibold tabular-nums text-muted-foreground">
                              {importResult.result.assignmentsSkipped}
                            </span>
                          </div>
                          {importResult.result.advancePaymentsCreated !== undefined && (
                            <div className="col-span-2 flex items-center gap-2 text-sm pt-1 border-t border-dashed border-border/50">
                              <Wallet className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                              <span className="text-muted-foreground">Hạn mức ứng đã cập nhật</span>
                              <span className="ml-auto font-semibold tabular-nums text-green-700 dark:text-green-400">
                                {importResult.result.advancePaymentsCreated}
                              </span>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>

                  {hasRowErrors && (
                    <div className="w-full space-y-2" role="alert">
                      <div className="flex items-center gap-1.5">
                        <XCircle className="h-3.5 w-3.5 text-destructive shrink-0" />
                        <p className="text-sm font-medium text-destructive">
                          Chi tiết lỗi ({errorCount} dòng)
                        </p>
                      </div>
                      <ScrollArea className="max-h-44 rounded-xl border border-destructive/20">
                        <div className="p-2.5 space-y-1.5">
                          {rowErrors.map((err, idx) => (
                            <div
                              key={`${err.sheet ?? ""}-${err.rowNumber}-${idx}`}
                              className="rounded-lg border border-destructive/15 bg-destructive/5 px-2.5 py-2 text-xs"
                            >
                              <p className="font-medium text-destructive break-words">
                                {err.sheet ? `${err.sheet} · ` : ""}Dòng {err.rowNumber}
                                {err.cccd ? ` · ${err.cccd}` : ""}
                                {err.fullname ? ` · ${err.fullname}` : ""}
                              </p>
                              <p className="mt-0.5 text-muted-foreground break-words">{err.message}</p>
                            </div>
                          ))}
                        </div>
                      </ScrollArea>
                    </div>
                  )}
                </div>
                <DialogFooter className="px-5 py-4 border-t flex flex-row gap-2">
                  <Button variant="outline" onClick={resetState} className="flex-1">
                    Nhập file khác
                  </Button>
                  <Button onClick={handleClose} className="flex-1">
                    Đóng
                  </Button>
                </DialogFooter>
              </>
            );
          })()
        ) : (
          <>
            {/* Body */}
            <div className="px-5 py-4 space-y-5">
              {/* Month selector */}
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <CalendarDays className="h-4 w-4 text-muted-foreground shrink-0" />
                  Kỳ lương
                </label>
                <Select
                  value={selectedMonth}
                  onValueChange={(value) => {
                    manualMonthRef.current = true;
                    setSelectedMonth(value);
                  }}
                >
                  <SelectTrigger className="h-auto rounded-lg border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 transition-colors hover:border-slate-300 focus:ring-2 focus:ring-emerald-500/40 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {monthOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                        {opt.isCurrent ? " (tháng này)" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="border-t border-dashed border-border/60" />

              {/* File upload */}
              <div className="space-y-2">
                <p className="text-sm font-semibold">File Excel</p>
                <div className="rounded-xl border bg-muted/30 px-4 py-3 space-y-2">
                  <p className="text-xs font-medium text-foreground">Định dạng cột:</p>
                  <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">B</span><span className="text-muted-foreground">CCCD</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">C</span><span className="text-muted-foreground">Dự án / Khách hàng</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">D</span><span className="text-muted-foreground">Vị trí</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">E</span><span className="text-muted-foreground">Số điện thoại</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">F</span><span className="text-muted-foreground">Họ và tên</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">G</span><span className="text-muted-foreground">Tên tài khoản NH</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">H</span><span className="text-muted-foreground">Số tài khoản NH</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">I</span><span className="text-muted-foreground">Tên ngân hàng</span></div>
                    <div className="flex gap-2"><span className="font-semibold text-primary w-4">J</span><span className="text-muted-foreground">Hạn mức được ứng <span className="text-muted-foreground">(để trống hoặc 0 = chỉ nhập NV)</span></span></div>
                  </div>
                </div>
                <FileDropZone
                  file={selectedFile}
                  onFileChange={handleFileChange}
                  accept=".xlsx"
                  inputId="import-file-input"
                />
                <label
                  htmlFor="force-flexpay-reprocess"
                  className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-foreground"
                >
                  <Checkbox
                    id="force-flexpay-reprocess"
                    checked={forceReprocess}
                    onCheckedChange={(checked) => setForceReprocess(checked === true)}
                  />
                  Xử lý lại tệp
                </label>
              </div>

              {/* Inline error banner */}
              {importError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-sm text-destructive"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium">Không thể nhập bảng lương</p>
                    <p className="text-xs break-words text-destructive/90">{importError}</p>
                  </div>
                </div>
              )}

              {/* Progress */}
              {importTemplateMutation.isPending && (
                <div className="space-y-2 px-3 py-2.5 rounded-xl bg-muted/50 border">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">{statusLabel}</span>
                    <span className="font-medium tabular-nums">{importProgress}%</span>
                  </div>
                  <Progress value={importProgress} className="h-1.5" />
                </div>
              )}
            </div>

            {/* Footer */}
            <DialogFooter className="px-5 py-4 border-t flex flex-row gap-2">
              <Button
                variant="outline"
                onClick={handleClose}
                disabled={importTemplateMutation.isPending}
                className="min-w-[72px]"
              >
                Hủy
              </Button>
              <Button
                onClick={handleImport}
                disabled={!selectedFile || importTemplateMutation.isPending}
                className="flex-1 gap-1.5"
              >
                {importTemplateMutation.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Đang xử lý...
                  </>
                ) : (
                  <>
                    <FileSpreadsheet className="w-4 h-4" />
                    Nhập
                  </>
                )}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
