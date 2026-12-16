import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Search, Save, Trash2, X } from "lucide-react";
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
import ListPagination from "./ListPagination";
import ClearSearchButton from "./ClearSearchButton";
import FilterResultStatus from "./FilterResultStatus";
import type { AmenityResponse } from "../services/amenityApi";
import { localizedText } from "../i18n";
import { formatVnd } from "../lib/currency";
import { editActionButtonClassName } from "../lib/actionButtonStyles";

type RoomAmenitiesTabProps = {
  amenities: AmenityResponse[];
  isLoading: boolean;
  isError: boolean;
  canManage: boolean;
  onSave: (amenity: AmenityResponse, changes: Pick<AmenityResponse, "name" | "price">) => void | Promise<void>;
  onDelete?: (amenity: AmenityResponse) => Promise<void>;
  deletingId?: number | null;
};

const normalizeText = (value: string) => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
export default function RoomAmenitiesTab({ amenities, isLoading, isError, canManage, onSave, onDelete, deletingId }: RoomAmenitiesTabProps) {
  const { i18n } = useTranslation();
  const [search, setSearch] = useState("");
  const [editingAmenity, setEditingAmenity] = useState<AmenityResponse | null>(null);
  const [confirmDeleteAmenity, setConfirmDeleteAmenity] = useState<AmenityResponse | null>(null);
  const [editForm, setEditForm] = useState({ name: "", price: "" });
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const normalizedSearch = normalizeText(search);
  const filteredAmenities = useMemo(
    () => amenities.filter((amenity) => !normalizedSearch || normalizeText(amenity.name).includes(normalizedSearch)),
    [amenities, normalizedSearch],
  );
  const totalPages = Math.max(1, Math.ceil(filteredAmenities.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedAmenities = filteredAmenities.slice((safePage - 1) * pageSize, safePage * pageSize);
  const money = (value: number) => formatVnd(value, i18n.language);

  useEffect(() => {
    setPage(1);
  }, [normalizedSearch, pageSize]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const closeEditor = () => setEditingAmenity(null);
  const saveEdit = async () => {
    if (!editingAmenity) return;
    const name = editForm.name.trim();
    const price = Number(editForm.price);
    if (!name || !editForm.price || !Number.isFinite(price) || price < 0) {
      setSaveError(!name
        ? localizedText("Vui lòng nhập tên tiện ích.", "Enter an amenity name.")
        : localizedText("Vui lòng nhập mức giá hợp lệ không âm.", "Enter a valid non-negative price."));
      return;
    }
    setIsSaving(true);
    setSaveError("");
    try {
      await onSave(editingAmenity, { name, price });
      closeEditor();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : localizedText("Không thể cập nhật tiện ích.", "Could not update the amenity."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="p-4 sm:p-6">
      <div className="flex flex-col gap-4 border-b border-slate-100 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div>
            <h3 className="font-bold text-slate-900">{localizedText("Danh sách tiện ích", "Amenity list")}</h3>
            <p className="mt-1 text-sm text-slate-500">{localizedText("Tìm kiếm và quản lý giá tiện ích", "Search amenities and manage their prices")}</p>
          </div>
          <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
            {filteredAmenities.length} {localizedText("mục", "items")}
          </span>
        </div>
        <div className="w-full sm:w-72">
          <div className="relative block">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={localizedText("Tìm theo tên tiện ích...", "Search by amenity name...")} aria-label={localizedText("Tìm tiện ích", "Search amenities")} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-10 text-sm outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-50" />
            <ClearSearchButton value={search} onClear={() => setSearch("")} label={localizedText("Xóa tìm kiếm", "Clear search")} />
          </div>
        </div>
      </div>
      {isLoading ? (
        <p className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">{localizedText("Đang tải danh sách tiện ích...", "Loading amenities...")}</p>
      ) : isError ? (
        <p className="mt-5 rounded-xl border border-rose-200 bg-rose-50 p-6 text-center text-sm text-rose-600">{localizedText("Không thể tải danh sách tiện ích.", "Could not load amenities.")}</p>
      ) : filteredAmenities.length === 0 ? (
        <FilterResultStatus filterKey={search}><p className="mt-5 rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{localizedText("Không tìm thấy tiện ích phù hợp.", "No matching amenities found.")}</p></FilterResultStatus>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[26rem] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr className="border-b border-slate-200">
                <th scope="col" className="whitespace-nowrap px-4 py-3.5 font-semibold">{localizedText("STT", "No.")}</th>
                <th className="px-4 py-3.5 font-semibold">{localizedText("Tên tiện ích", "Amenity name")}</th>
                <th className="px-4 py-3.5 text-right font-semibold">{localizedText("Giá", "Price")}</th>
                {canManage && <th className="px-4 py-3.5 text-right font-semibold">{localizedText("Thao tác", "Actions")}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {paginatedAmenities.map((amenity, index) => (
                <tr key={amenity.id} className="transition-colors hover:bg-blue-50/40">
                  <td className="px-4 py-4 tabular-nums text-slate-500">{(safePage - 1) * pageSize + index + 1}</td>
                  <td className="px-4 py-4 font-medium text-slate-800">{amenity.name}</td>
                  <td className="px-4 py-4 text-right font-semibold tabular-nums text-slate-800">{money(amenity.price)}</td>
                  {canManage && <td className="px-3 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-2">
                      <button type="button" onClick={() => { setEditingAmenity(amenity); setEditForm({ name: amenity.name, price: String(amenity.price) }); }} className={editActionButtonClassName}>
                        <Pencil size={13} />{localizedText("Chỉnh sửa", "Edit")}
                      </button>
                      {onDelete && (
                        <button
                          type="button"
                          disabled={Boolean(amenity.inUse) || deletingId === amenity.id}
                          title={
                            amenity.inUse
                              ? localizedText(
                                  "Không thể xóa vì đang có phòng sử dụng tiện ích này",
                                  "Cannot delete because rooms are using this amenity",
                                )
                              : localizedText("Xóa tiện ích", "Delete amenity")
                          }
                          onClick={() => {
                            if (amenity.inUse) return;
                            setConfirmDeleteAmenity(amenity);
                          }}
                          className="inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200 bg-white px-3 text-xs font-semibold text-rose-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-rose-200 disabled:hover:bg-white disabled:hover:text-rose-600"
                        >
                          <Trash2 size={13} />{deletingId === amenity.id ? localizedText("Đang xóa...", "Deleting...") : localizedText("Xóa", "Delete")}
                        </button>
                      )}
                    </div>
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!isLoading && !isError && (
        <ListPagination totalItems={filteredAmenities.length} page={safePage} pageSize={pageSize} mode="table" onPageChange={setPage} onPageSizeChange={setPageSize} />
      )}

      {canManage && editingAmenity && (
        <div className="fixed inset-0 z-70 grid place-items-center bg-slate-950/45 p-4" onMouseDown={closeEditor}>
          <form onSubmit={(event) => { event.preventDefault(); saveEdit(); }} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div><p className="text-xs font-bold uppercase tracking-wider text-blue-600">{localizedText("Danh sách tiện ích", "Amenity list")}</p><h4 className="mt-1 text-xl font-bold text-slate-900">{localizedText("Chỉnh sửa tiện ích", "Edit amenity")}</h4></div>
              <button type="button" onClick={closeEditor} aria-label={localizedText("Đóng", "Close")} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X size={18} /></button>
            </div>
            {saveError && <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{saveError}</p>}
            <label className="mt-4 block text-sm font-semibold text-slate-700">{localizedText("Tên tiện ích", "Amenity name")}<input required autoFocus value={editForm.name} onChange={(event) => setEditForm((current) => ({ ...current, name: event.target.value }))} className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm font-normal outline-none focus:border-blue-400" /></label>
            <label className="mt-4 block text-sm font-semibold text-slate-700">{localizedText("Giá", "Price")}<input required type="number" min="0" value={editForm.price} onChange={(event) => setEditForm((current) => ({ ...current, price: event.target.value }))} className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm font-normal outline-none focus:border-blue-400" /></label>
            <div className="mt-6 flex justify-end gap-2"><button type="button" onClick={closeEditor} disabled={isSaving} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">{localizedText("Hủy", "Cancel")}</button><button type="submit" disabled={isSaving || !editForm.name.trim() || !editForm.price || !Number.isFinite(Number(editForm.price)) || Number(editForm.price) < 0} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"><Save size={15} />{isSaving ? localizedText("Đang lưu...", "Saving...") : localizedText("Lưu", "Save")}</button></div>
          </form>
        </div>
      )}

      <AlertDialog open={Boolean(confirmDeleteAmenity)} onOpenChange={(open) => { if (!open) setConfirmDeleteAmenity(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{localizedText("Xác nhận xóa tiện ích", "Delete amenity?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {localizedText(
                `Bạn có chắc muốn xóa tiện ích "${confirmDeleteAmenity?.name ?? ""}"? Hành động này không thể hoàn tác.`,
                `Are you sure you want to delete amenity "${confirmDeleteAmenity?.name ?? ""}"? This action cannot be undone.`,
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{localizedText("Hủy", "Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!confirmDeleteAmenity || !onDelete) return;
                const target = confirmDeleteAmenity;
                setConfirmDeleteAmenity(null);
                void onDelete(target);
              }}
              className="bg-rose-600 text-white hover:bg-rose-700"
            >
              {localizedText("Xóa tiện ích", "Delete amenity")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  );
}