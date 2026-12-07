#pragma once
#include <cstdint>
#include "components/services/storage/public/mojom/local_storage_control.mojom.h"
#include "services/network/public/mojom/cookie_manager.mojom.h"
namespace content {
class StoragePartition {
 public:
  static constexpr uint32_t REMOVE_DATA_MASK_COOKIES = 1 << 0;
  static constexpr uint32_t REMOVE_DATA_MASK_LOCAL_STORAGE = 1 << 1;
  static constexpr uint32_t REMOVE_DATA_MASK_INDEXEDDB = 1 << 2;
  static constexpr uint32_t REMOVE_DATA_MASK_FILE_SYSTEMS = 1 << 3;
  static constexpr uint32_t REMOVE_DATA_MASK_SERVICE_WORKERS = 1 << 4;
  static constexpr uint32_t REMOVE_DATA_MASK_CACHE_STORAGE = 1 << 5;
  storage::mojom::LocalStorageControl* GetLocalStorageControl() { return &local_storage; }
  network::mojom::CookieManager* GetCookieManagerForBrowserProcess() { return &cookie_manager; }
  storage::mojom::LocalStorageControl local_storage;
  network::mojom::CookieManager cookie_manager;
};
}
