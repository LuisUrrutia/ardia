// Copyright 2026 Ardia. Apache-2.0.

#include <cmath>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/time/time.h"
#include "chrome/browser/ardia/ac_container_partitions.h"
#include "chrome/browser/ardia/ac_engine.h"
#include "content/public/browser/browsing_data_filter_builder.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/storage_partition.h"
#include "services/network/public/mojom/cookie_manager.mojom.h"
#include "url/origin.h"

namespace ardia {
namespace {

uint32_t DataMask(std::string_view type) {
  if (type == "siteData") {
    return content::StoragePartition::REMOVE_DATA_MASK_COOKIES |
           content::StoragePartition::REMOVE_DATA_MASK_LOCAL_STORAGE |
           content::StoragePartition::REMOVE_DATA_MASK_INDEXEDDB |
           content::StoragePartition::REMOVE_DATA_MASK_FILE_SYSTEMS |
           content::StoragePartition::REMOVE_DATA_MASK_SERVICE_WORKERS |
           content::StoragePartition::REMOVE_DATA_MASK_CACHE_STORAGE;
  }
  if (type == "cookies") return content::StoragePartition::REMOVE_DATA_MASK_COOKIES;
  if (type == "localStorage") return content::StoragePartition::REMOVE_DATA_MASK_LOCAL_STORAGE;
  if (type == "indexedDB") return content::StoragePartition::REMOVE_DATA_MASK_INDEXEDDB;
  if (type == "fileSystems") return content::StoragePartition::REMOVE_DATA_MASK_FILE_SYSTEMS;
  if (type == "serviceWorkers") return content::StoragePartition::REMOVE_DATA_MASK_SERVICE_WORKERS;
  if (type == "cacheStorage") return content::StoragePartition::REMOVE_DATA_MASK_CACHE_STORAGE;
  return 0;
}

}
}

AC_PROFILE_CALL(ac_container_clear) {
  const std::string container = call.String("container");
  const content::StoragePartitionConfig config =
      ardia::ContainerPartitionConfig(call.profile(), container);
  if (config.is_default()) return call.TakeReply().Error("invalid container");
  uint32_t mask = 0;
  bool clear_cache = false;
  if (const base::ListValue* types = call.args().FindList("types")) {
    for (const base::Value& type : *types) {
      if (type.is_string() && type.GetString() == "cache") {
        clear_cache = true;
        continue;
      }
      const uint32_t bit = type.is_string() ? ardia::DataMask(type.GetString()) : 0;
      if (!bit) return call.TakeReply().Error("unknown container data type");
      mask |= bit;
    }
  }
  if (!mask && !clear_cache) return call.TakeReply().Error("container data types required");
  base::Time begin;
  const double since = call.Double("since");
  if (std::isfinite(since) && since > 0) {
    begin = base::Time::FromMillisecondsSinceUnixEpoch(since);
  }
  base::Time end = base::Time::Max();
  const double until = call.Double("until");
  if (std::isfinite(until) && until > 0) {
    end = base::Time::FromMillisecondsSinceUnixEpoch(until);
  }
  if (begin > end) return call.TakeReply().Error("invalid container data time range");
  const std::string origin_text = call.String("origin");
  std::optional<url::Origin> origin;
  auto filter = content::BrowsingDataFilterBuilder::Create(
      content::BrowsingDataFilterBuilder::Mode::kDelete);
  if (!origin_text.empty()) {
    const GURL origin_url(origin_text);
    if (!origin_url.is_valid() || !origin_url.has_host()) {
      return call.TakeReply().Error("invalid origin");
    }
    origin = url::Origin::Create(origin_url);
    filter->AddOrigin(*origin);
  }
  auto cookie_filter = network::mojom::CookieDeletionFilter::New();
  if (!origin_text.empty()) {
    cookie_filter->host_name = GURL(origin_text).host();
  }
  content::StoragePartition* partition =
      content::BrowserContext::GetStoragePartition(call.profile(), config);
  const size_t tasks = static_cast<size_t>(mask != 0) +
                       static_cast<size_t>(clear_cache);
  base::RepeatingClosure complete = base::BarrierClosure(
      tasks, base::BindOnce([](Reply reply) {
        reply.Send(base::DictValue().Set("ok", true));
      }, call.TakeReply()));
  if (mask) {
    partition->ClearData(mask, filter.get(), {}, std::move(cookie_filter), false,
                         begin, end, base::BindOnce(complete));
  }
  if (clear_cache) {
    base::RepeatingCallback<bool(const GURL&)> matcher;
    if (origin) {
      matcher = base::BindRepeating(
          [](url::Origin expected, const GURL& candidate) {
            return url::Origin::Create(candidate) == expected;
          },
          *origin);
    }
    partition->ClearHttpAndMediaCaches(begin, end, matcher,
                                       base::BindOnce(complete));
  }
}

AC_PROFILE_CALL(ac_container_delete) {
  const std::string container = call.String("container");
  if (container.empty()) return call.TakeReply().Error("invalid container");
  ardia::DeleteContainerPartition(
      call.profile(), container,
      base::BindOnce([](Reply reply, bool deleted) {
        reply.Send(base::DictValue().Set("ok", deleted));
      }, call.TakeReply()));
}
