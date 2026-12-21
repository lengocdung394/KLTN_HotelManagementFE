import { baseApi } from "./baseApi";

type ApiResponse<T> = {
  code: number;
  message?: string;
  result: T;
};

type PublicHotel = {
  id: number;
  imageUrls?: string[] | null;
  paymentTimeoutMinutes?: number | null;
};

export type BranchSettingsResponse = {
  hotelId: number;
  hotelName: string;
  paymentTimeoutMinutes: number;
};

export const branchHotelApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicBranchImages: builder.query<string[], string>({
      query: () => ({ url: "/hotel/public/all", method: "GET" }),
      transformResponse: (response: ApiResponse<PublicHotel[]>, _meta, hotelId) => {
        if (!Array.isArray(response.result)) {
          throw new Error("BE trả về danh sách khách sạn không hợp lệ.");
        }
        return response.result.find((hotel) => String(hotel.id) === hotelId)?.imageUrls ?? [];
      },
      providesTags: ["BranchHotelImages"],
    }),
    getCurrentBranchImages: builder.query<string[], void>({
      query: () => ({ url: "/hotel/current/images", method: "GET" }),
      transformResponse: (response: ApiResponse<string[]>) => {
        if (!Array.isArray(response.result)) {
          throw new Error("BE trả về danh sách ảnh chi nhánh không hợp lệ.");
        }
        return response.result;
      },
      providesTags: ["BranchHotelImages"],
    }),
    updateCurrentBranchImages: builder.mutation<string[], string[]>({
      query: (imageUrls) => ({
        url: "/hotel/current/images",
        method: "PUT",
        data: { imageUrls },
      }),
      transformResponse: (response: ApiResponse<string[]>) => {
        if (!Array.isArray(response.result)) {
          throw new Error("BE trả về danh sách ảnh chi nhánh không hợp lệ.");
        }
        return response.result;
      },
      invalidatesTags: ["BranchHotelImages"],
    }),
    getCurrentBranchSettings: builder.query<BranchSettingsResponse, void>({
      query: () => ({ url: "/hotel/current/settings", method: "GET" }),
      transformResponse: (response: ApiResponse<BranchSettingsResponse>) => response.result,
      providesTags: ["BranchHotelImages"],
    }),
    updateCurrentBranchSettings: builder.mutation<BranchSettingsResponse, { paymentTimeoutMinutes: number }>({
      query: (data) => ({
        url: "/hotel/current/settings",
        method: "PUT",
        data,
      }),
      transformResponse: (response: ApiResponse<BranchSettingsResponse>) => response.result,
      invalidatesTags: ["BranchHotelImages"],
    }),
  }),
});

export const {
  useGetPublicBranchImagesQuery,
  useGetCurrentBranchImagesQuery,
  useUpdateCurrentBranchImagesMutation,
  useGetCurrentBranchSettingsQuery,
  useUpdateCurrentBranchSettingsMutation,
} = branchHotelApi;
