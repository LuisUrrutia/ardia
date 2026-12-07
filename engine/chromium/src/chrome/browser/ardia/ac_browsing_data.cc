// Copyright 2026 Ardia. Apache-2.0.

#include "chrome/browser/ardia/ac_engine.h"
#include "chrome/browser/ardia/ac_container_partitions.h"
#include "chrome/browser/ardia/ac_storage_clears.h"

#include <cmath>
#include <string_view>
#include <utility>

#include "base/functional/bind.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "chrome/browser/browsing_data/chrome_browsing_data_remover_constants.h"
#include "content/public/browser/browsing_data_remover.h"
#include "content/public/browser/storage_partition.h"

namespace ardia {
namespace {

uint64_t MaskFor(std::string_view type) {
  if (type == "history") {
    return chrome_browsing_data_remover::DATA_TYPE_HISTORY;
  }
  if (type == "siteData") {
    return chrome_browsing_data_remover::DATA_TYPE_SITE_DATA;
  }
  if (type == "cache") {
    return content::BrowsingDataRemover::DATA_TYPE_CACHE;
  }
  if (type == "downloads") {
    return content::BrowsingDataRemover::DATA_TYPE_DOWNLOADS;
  }
  if (type == "formData") {
    return chrome_browsing_data_remover::DATA_TYPE_FORM_DATA;
  }
  if (type == "siteSettings") {
    return chrome_browsing_data_remover::DATA_TYPE_CONTENT_SETTINGS;
  }
  return 0;
}

constexpr uint64_t kCarriedStorageTypes =
    content::BrowsingDataRemover::DATA_TYPE_LOCAL_STORAGE |
    content::BrowsingDataRemover::DATA_TYPE_COOKIES;

class AllClearFence {
 public:
  explicit AllClearFence(base::WeakPtr<Profile> profile)
      : profile_(std::move(profile)) {
    if (profile_) {
      StateFor<StorageClears>(profile_.get()).BeganEverySite();
    }
  }
  AllClearFence(AllClearFence&& other) noexcept
      : profile_(std::move(other.profile_)) {
    other.profile_ = base::WeakPtr<Profile>();
  }
  AllClearFence& operator=(const AllClearFence&) = delete;
  AllClearFence(const AllClearFence&) = delete;
  ~AllClearFence() { End(); }

  void End() {
    if (profile_) {
      StateFor<StorageClears>(profile_.get()).EndedEverySite();
      profile_ = base::WeakPtr<Profile>();
    }
  }

 private:
  base::WeakPtr<Profile> profile_;
};

class Done : public content::BrowsingDataRemover::Observer {
 public:
  Done(content::BrowsingDataRemover* remover,
       Reply reply,
       AllClearFence fence,
       base::WeakPtr<Profile> profile,
       uint32_t partition_mask,
       bool clear_cache,
       base::Time begin)
      : reply_(std::move(reply)),
        fence_(std::move(fence)),
        profile_(std::move(profile)),
        partition_mask_(partition_mask),
        clear_cache_(clear_cache),
        begin_(begin) {
    observation_.Observe(remover);
  }

  ~Done() override { fence_.End(); }

  void OnBrowsingDataRemoverDone(uint64_t failed_data_types) override {
    observation_.Reset();
    if (failed_data_types || !profile_ || (!partition_mask_ && !clear_cache_)) {
      return Finish(failed_data_types == 0 && profile_);
    }
    ardia::ClearContainerPartitions(
        profile_.get(), partition_mask_, clear_cache_, begin_, base::Time::Max(),
        base::BindOnce(&Done::OnContainersCleared, base::Unretained(this)));
  }

  void OnContainersCleared() { Finish(true); }

  void Finish(bool ok) {
    fence_.End();
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(
                       [](Reply reply, bool ok) {
                         reply.Send(base::DictValue().Set("ok", ok));
                       },
                       std::move(reply_), ok));
    delete this;
  }

 private:
  Reply reply_;
  AllClearFence fence_;
  base::WeakPtr<Profile> profile_;
  uint32_t partition_mask_;
  bool clear_cache_;
  base::Time begin_;
  base::ScopedObservation<content::BrowsingDataRemover,
                          content::BrowsingDataRemover::Observer>
      observation_{this};
};

}
}

AC_PROFILE_CALL(ac_browsing_data_clear) {
  uint64_t mask = 0;
  if (const base::ListValue* types = call.args().FindList("types")) {
    for (const base::Value& type : *types) {
      const uint64_t bits =
          type.is_string() ? ardia::MaskFor(type.GetString()) : 0;
      if (!bits) {
        return call.TakeReply().Error("unknown type");
      }
      mask |= bits;
    }
  }
  if (!mask) {
    return call.TakeReply().Error("types required");
  }
  base::Time begin;
  const double since = call.Double("since", call.Double("sinceMs"));
  if (std::isfinite(since) && since > 0) {
    begin = base::Time::FromMillisecondsSinceUnixEpoch(since);
  }
  const bool fences_storage =
      (mask & (ardia::kCarriedStorageTypes |
               chrome_browsing_data_remover::DATA_TYPE_SITE_DATA)) != 0;
  uint32_t partition_mask = 0;
  const bool clear_cache =
      (mask & content::BrowsingDataRemover::DATA_TYPE_CACHE) != 0;
  if (mask & content::BrowsingDataRemover::DATA_TYPE_COOKIES) {
    partition_mask |= content::StoragePartition::REMOVE_DATA_MASK_COOKIES;
  }
  if (mask & content::BrowsingDataRemover::DATA_TYPE_LOCAL_STORAGE) {
    partition_mask |= content::StoragePartition::REMOVE_DATA_MASK_LOCAL_STORAGE |
                      content::StoragePartition::REMOVE_DATA_MASK_INDEXEDDB;
  }
  if (mask & chrome_browsing_data_remover::DATA_TYPE_SITE_DATA) {
    partition_mask |= content::StoragePartition::REMOVE_DATA_MASK_COOKIES |
                      content::StoragePartition::REMOVE_DATA_MASK_LOCAL_STORAGE |
                      content::StoragePartition::REMOVE_DATA_MASK_INDEXEDDB |
                      content::StoragePartition::REMOVE_DATA_MASK_FILE_SYSTEMS |
                      content::StoragePartition::REMOVE_DATA_MASK_SERVICE_WORKERS |
                      content::StoragePartition::REMOVE_DATA_MASK_CACHE_STORAGE;
  }
  ardia::AllClearFence fence(fences_storage ? call.profile()->GetWeakPtr()
                                            : base::WeakPtr<Profile>());
  base::OnceCallback<void()> start = base::BindOnce(
      [](base::WeakPtr<Profile> profile, base::Time begin, uint64_t mask,
         ardia::Reply reply, ardia::AllClearFence fence,
         uint32_t partition_mask, bool clear_cache) {
        if (!profile) {
          return reply.Send(base::DictValue().Set("ok", false));
        }
        content::BrowsingDataRemover* remover =
            profile->GetBrowsingDataRemover();
        remover->RemoveAndReply(
            begin, base::Time::Max(), mask,
            content::BrowsingDataRemover::ORIGIN_TYPE_UNPROTECTED_WEB,
            new ardia::Done(remover, std::move(reply), std::move(fence),
                            profile, partition_mask, clear_cache, begin));
      },
      call.profile()->GetWeakPtr(), begin, mask, call.TakeReply(),
      std::move(fence), partition_mask, clear_cache);
  if (fences_storage) {
    ardia::StateFor<ardia::StorageClears>(call.profile())
        .WhenAllWritesDrained(std::move(start));
  } else {
    std::move(start).Run();
  }
}
