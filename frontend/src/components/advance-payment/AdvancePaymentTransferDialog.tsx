import { memo, useMemo, useState } from 'react';
import { Download, Loader2, ArrowUpFromLine } from 'lucide-react';
import {
  useAvailableMonths,
  useExportAdvancePayments,
} from '@/hooks/api/useAdvancePayments';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogNavyHeader,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatMonthDisplay } from '@/utils/advancePaymentHelpers';
import { AdvancePaymentResultUploadDialog } from './AdvancePaymentResultUploadDialog';

// Same period rule as the backend (clock.PeriodCycleStartDay = 20): days 1–19
// belong to the previous month's period, from the 20th the current month's
// period begins.
function currentAdvanceMonth(now = new Date()): string {
  const d = now.getDate();
  const m = new Date(now.getFullYear(), now.getMonth() - (d >= 20 ? 0 : 1), 1);
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
}

interface AdvancePaymentTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const AdvancePaymentTransferDialog = memo(
  function AdvancePaymentTransferDialog({
    open,
    onOpenChange,
  }: AdvancePaymentTransferDialogProps) {
    const [isUploadDialogOpen, setIsUploadDialogOpen] = useState(false);
    const [selectedMonth, setSelectedMonth] = useState<string | undefined>(
      undefined,
    );
    const exportMutation = useExportAdvancePayments();
    const { data: availableMonthsData } = useAvailableMonths();

    const months = useMemo(
      () =>
        Array.isArray(availableMonthsData?.data) ? availableMonthsData.data : [],
      [availableMonthsData],
    );

    const todayMonth = currentAdvanceMonth();
    const effectiveMonth =
      selectedMonth ??
      (months.some((m) => m.forMonth === todayMonth)
        ? todayMonth
        : months[0]?.forMonth ?? todayMonth);

    return (
      <>
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent className="max-w-md gap-0 overflow-hidden" contentPadding="none" hideCloseButton>
            <DialogNavyHeader
              title="Chuyển lô ứng lương"
              description="Quản lý và theo dõi các lượt chuyển tiền ứng lương"
            />

            {/* Month picker */}
            <div className="px-5 pt-5 space-y-2">
              <label className="text-sm font-medium">Kỳ ứng lương</label>
              <Select
                value={effectiveMonth}
                onValueChange={setSelectedMonth}
              >
                <SelectTrigger className="w-full h-10">
                  <SelectValue placeholder="Chọn kỳ" />
                </SelectTrigger>
                <SelectContent>
                  {months.map((m) => (
                    <SelectItem key={m.forMonth} value={m.forMonth}>
                      {formatMonthDisplay(m.forMonth)} ({m.employeeCount} NV)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Actions */}
            <div className="px-5 py-6 space-y-3">
              <Button
                variant="outline"
                className="w-full justify-start gap-2 h-10"
                onClick={() => exportMutation.mutate({ forMonth: effectiveMonth })}
                disabled={exportMutation.isPending}
              >
                {exportMutation.isPending
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : <Download className="w-4 h-4" />
                }
                Xuất chuyển lô
              </Button>
              <Button
                variant="outline"
                className="w-full justify-start gap-2 h-10"
                onClick={() => setIsUploadDialogOpen(true)}
              >
                <ArrowUpFromLine className="w-4 h-4" />
                Nhập KQ chuyển
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <AdvancePaymentResultUploadDialog open={isUploadDialogOpen} onOpenChange={setIsUploadDialogOpen} />
      </>
    );
  },
);
