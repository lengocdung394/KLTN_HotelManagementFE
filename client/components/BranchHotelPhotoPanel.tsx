import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Images, Maximize2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useGetPublicBranchImagesQuery } from "../services/branchHotelApi";
import { optimizeCloudinaryImage } from "../lib/cloudinaryImage";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";

export default function BranchHotelPhotoPanel({
  hotelId,
  hotelName,
}: {
  hotelId: string | null;
  hotelName: string | null;
}) {
  const { t } = useTranslation();
  const {
    currentData: images = [],
    isLoading,
    isError,
  } = useGetPublicBranchImagesQuery(hotelId ?? "", { skip: !hotelId });
  const photos = images;
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  useEffect(() => {
    setActiveIndex(null);
  }, [hotelId]);

  const showPhoto = (index: number) => {
    setActiveIndex((index + photos.length) % photos.length);
  };

  return (
    <section className="mb-7 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <div className="flex items-center gap-3 px-5 pt-5">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-blue-50 text-blue-600">
          <Images size={19} />
        </span>
        <div>
          <h3 className="font-bold text-slate-900">{hotelName || t("branchPhotos.hotelFallback")} · {t("branchPhotos.titleSuffix")}</h3>
          <p className="mt-0.5 text-xs text-slate-500">{t("branchPhotos.subtitle")}</p>
        </div>
      </div>
      {isLoading ? (
        <p className="px-5 py-7 text-sm text-slate-500">{t("branchPhotos.loading")}</p>
      ) : isError ? (
        <p role="alert" className="px-5 py-7 text-sm text-rose-700">{t("branchPhotos.loadError")}</p>
      ) : photos.length === 0 ? (
        <p className="px-5 py-7 text-sm text-slate-500">{t("branchPhotos.empty")}</p>
      ) : (
            <div className="relative p-4">
              <div className="grid h-64 grid-cols-4 grid-rows-2 gap-2 overflow-hidden rounded-xl sm:h-80 lg:h-[420px]">
                <button
                  type="button"
                  onClick={() => setActiveIndex(0)}
                  className={`group relative col-span-2 row-span-2 overflow-hidden bg-slate-100 text-left ${photos.length === 1 ? "col-span-4" : ""}`}
                >
                  <img
                    src={optimizeCloudinaryImage(photos[0], 1920)}
                    alt={t("branchPhotos.imageAlt", { hotel: hotelName || t("branchPhotos.hotelFallback"), index: 1 })}
                    className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.02]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/65 via-transparent to-transparent" />
                  <span className="absolute bottom-3 left-3 rounded-full bg-amber-400 px-3 py-1 text-xs font-bold text-slate-950 shadow">
                    {t("branchPhotos.imageCounter", { current: 1, total: photos.length })}
                  </span>
                </button>
                {photos.slice(1, 5).map((image, index) => {
                  const photoIndex = index + 1;
                  const layout = photos.length === 2
                    ? "col-span-2 row-span-2"
                    : photos.length === 3
                      ? "col-span-2 row-span-1"
                      : photos.length === 4 && index === 0
                        ? "col-span-2 row-span-1"
                        : "col-span-1 row-span-1";
                  const hasMorePhotos = index === 3 && photos.length > 5;

                  return (
                    <button
                      key={`${image}-${photoIndex}`}
                      type="button"
                      onClick={() => setActiveIndex(photoIndex)}
                      aria-label={t("branchPhotos.imageAlt", { hotel: hotelName || t("branchPhotos.hotelFallback"), index: photoIndex + 1 })}
                      className={`group relative overflow-hidden bg-slate-100 ${layout}`}
                    >
                      <img
                        src={optimizeCloudinaryImage(image, 960)}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                      />
                      {hasMorePhotos && (
                        <span className="absolute inset-0 flex items-center justify-center bg-slate-950/60 text-lg font-bold text-white">
                          +{photos.length - 5}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setActiveIndex(0)}
                className="absolute bottom-7 right-7 inline-flex items-center gap-2 rounded-xl bg-white/95 px-4 py-2.5 text-xs font-bold text-slate-800 shadow-lg backdrop-blur transition hover:bg-amber-400"
              >
                <Maximize2 size={15} />
                {t("branchPhotos.viewAll", { count: photos.length })}
              </button>
              <Dialog open={activeIndex !== null} onOpenChange={(open) => !open && setActiveIndex(null)}>
                <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] max-w-5xl border-0 bg-slate-950 p-3 text-white sm:p-5">
                  <DialogTitle className="sr-only">
                    {t("branchPhotos.titleSuffix")} · {hotelName || t("branchPhotos.hotelFallback")}
                  </DialogTitle>
                  {activeIndex !== null && (
                    <div className="relative flex min-h-0 flex-col items-center justify-center">
                      <img
                        src={optimizeCloudinaryImage(photos[activeIndex], 1920)}
                        alt={t("branchPhotos.imageAlt", { hotel: hotelName || t("branchPhotos.hotelFallback"), index: activeIndex + 1 })}
                        className="max-h-[75vh] w-full rounded-lg object-contain"
                      />
                      {photos.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() => showPhoto(activeIndex - 1)}
                            aria-label={t("branchPhotos.previousImage")}
                            className="absolute left-2 grid h-10 w-10 place-items-center rounded-full bg-white/20 backdrop-blur hover:bg-white/35 sm:left-4"
                          >
                            <ChevronLeft size={22} />
                          </button>
                          <button
                            type="button"
                            onClick={() => showPhoto(activeIndex + 1)}
                            aria-label={t("branchPhotos.nextImage")}
                            className="absolute right-2 grid h-10 w-10 place-items-center rounded-full bg-white/20 backdrop-blur hover:bg-white/35 sm:right-4"
                          >
                            <ChevronRight size={22} />
                          </button>
                        </>
                      )}
                      <p className="pt-3 text-sm text-white/80">
                        {t("branchPhotos.imageCounter", { current: activeIndex + 1, total: photos.length })}
                      </p>
                    </div>
                  )}
                </DialogContent>
              </Dialog>
            </div>
      )}
    </section>
  );
}
