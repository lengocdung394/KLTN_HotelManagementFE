import { Pencil, Search, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import ListPagination from "./ListPagination";
import ClearSearchButton from "./ClearSearchButton";
import FilterResultStatus from "./FilterResultStatus";
import { editActionButtonClassName } from "../lib/actionButtonStyles";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";

export type BuildingItem = { id: string; name: string };

type BuildingManagementPanelProps = {
  query: string;
  filteredBuildings: BuildingItem[];
  floorCountsByBuilding?: Record<string, number>;
  onQueryChange: (value: string) => void;
  onEdit: (building: BuildingItem) => void;
  onDelete?: (building: BuildingItem) => Promise<void>;
  deletingBuildingId?: string | null;
  canManage: boolean;
};

const deleteActionButtonClassName =
  "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200 bg-white px-3 text-xs font-semibold text-rose-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-rose-200 disabled:hover:bg-white disabled:hover:text-rose-600";

export default function BuildingManagementPanel({
  query,
  filteredBuildings,
  floorCountsByBuilding,
  onQueryChange,
  onEdit,
  onDelete,
  deletingBuildingId,
  canManage,
}: BuildingManagementPanelProps) {
  const { t, i18n } = useTranslation();
  const isEn = i18n.resolvedLanguage?.startsWith("en");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [confirmBuilding, setConfirmBuilding] = useState<BuildingItem | null>(null);
  const totalPages = Math.max(1, Math.ceil(filteredBuildings.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedBuildings = filteredBuildings.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => {
    setPage(1);
  }, [query, pageSize]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const handleConfirmDelete = async () => {
    if (!confirmBuilding || !onDelete) return;
    const target = confirmBuilding;
    setConfirmBuilding(null);
    await onDelete(target);
  };

  return <div className="border-b border-slate-100 p-4">
    <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">{t("room.buildingList", "Danh sách tòa nhà")}</p>
      <div className="relative w-full sm:w-64">
        <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
        <input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder={t("room.searchBuildings")} className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-9 text-xs outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100" />
        <ClearSearchButton value={query} onClear={() => onQueryChange("")} label={t("common.clearSearch")} className="h-6 w-6" />
      </div>
    </div>
    {canManage && <p className="mb-3 text-xs text-slate-500">{t("room.addBuildingHint")}</p>}
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full min-w-[480px] text-left text-sm">
        <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            <th scope="col" className="whitespace-nowrap px-4 py-3">{t("common.serialNumber", "STT")}</th>
            <th scope="col" className="px-4 py-3">{t("room.buildingNameColumn")}</th>
            <th scope="col" className="px-4 py-3">{isEn ? "Floors" : "Số tầng"}</th>
            {canManage && <th scope="col" className="px-4 py-3 text-right">{t("room.actionsColumn")}</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {paginatedBuildings.map((building, index) => {
            const floorCount = floorCountsByBuilding?.[building.id] ?? 0;
            const hasFloors = floorCount > 0;
            const isDeleting = deletingBuildingId === building.id;
            return <tr key={building.id} className="hover:bg-slate-50/70">
              <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-500">{(safePage - 1) * pageSize + index + 1}</td>
              <td className="px-4 py-3 font-semibold text-slate-800">{building.name}</td>
              <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-600">{floorCount}</td>
              {canManage && <td className="px-4 py-2 text-right">
                <div className="inline-flex items-center justify-end gap-2">
                  <button type="button" onClick={() => onEdit(building)} aria-label={`${t("room.editBuilding")} ${building.name}`} className={editActionButtonClassName}>
                    <Pencil size={13} />{t("common.edit")}
                  </button>
                  {onDelete && (
                    <button
                      type="button"
                      disabled={hasFloors || isDeleting}
                      onClick={() => setConfirmBuilding(building)}
                      title={
                        hasFloors
                          ? (isEn ? "Delete all floors in this building first" : "Cần xóa hết tầng trước khi xóa tòa nhà")
                          : (isEn ? "Delete building" : "Xóa tòa nhà")
                      }
                      aria-label={`${isEn ? "Delete building" : "Xóa tòa nhà"} ${building.name}`}
                      className={deleteActionButtonClassName}
                    >
                      <Trash2 size={13} />{isDeleting ? (isEn ? "Deleting..." : "Đang xóa...") : (isEn ? "Delete" : "Xóa")}
                    </button>
                  )}
                </div>
              </td>}
            </tr>;
          })}
          {filteredBuildings.length === 0 && <tr><td colSpan={canManage ? 4 : 3} className="p-0"><FilterResultStatus filterKey={query}><p className="px-4 py-6 text-center text-xs text-slate-400">{t("room.noBuildingsFound")}</p></FilterResultStatus></td></tr>}
        </tbody>
      </table>
    </div>
    <ListPagination totalItems={filteredBuildings.length} page={safePage} pageSize={pageSize} mode="table" onPageChange={setPage} onPageSizeChange={setPageSize} />
    <AlertDialog open={Boolean(confirmBuilding)} onOpenChange={(open) => { if (!open) setConfirmBuilding(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{isEn ? "Delete building?" : "Xác nhận xóa tòa nhà"}</AlertDialogTitle>
          <AlertDialogDescription>
            {isEn
              ? `Are you sure you want to delete building "${confirmBuilding?.name ?? ""}"? This action cannot be undone.`
              : `Bạn có chắc muốn xóa tòa nhà "${confirmBuilding?.name ?? ""}"? Hành động này không thể hoàn tác.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{isEn ? "Cancel" : "Hủy"}</AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirmDelete} className="bg-rose-600 text-white hover:bg-rose-700">
            {isEn ? "Delete" : "Xóa tòa nhà"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
