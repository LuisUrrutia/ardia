// Copyright 2026 Ardia. Apache-2.0.

#include "chrome/browser/ardia/ac_container_partitions.h"
#include "chrome/browser/ardia/ac_engine.h"

#include <string>
#include <set>

#include "base/files/file_enumerator.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/containers/span.h"
#include "base/hash/sha1.h"
#include "base/strings/string_number_conversions.h"
#include "base/task/thread_pool.h"
#include "chrome/browser/profiles/profile.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/site_instance.h"
#include "content/browser/web_contents/web_contents_impl.h"
#include "content/public/browser/storage_partition.h"
#include "content/public/browser/storage_partition_config.h"
#include "content/public/browser/web_contents.h"

namespace ardia {

content::StoragePartitionConfig ContainerPartitionConfig(
    Profile* profile,
    std::string_view container) {
  if (!profile || container.empty() || profile->IsOffTheRecord()) {
    return {};
  }
  const std::string identity = PathToUTF8(profile->GetPath()) + ":" +
                               std::string(container);
  const std::string digest = base::SHA1HashString(identity);
  const std::string name = base::HexEncode(base::as_byte_span(digest));
  return content::StoragePartitionConfig::Create(profile, "ardia-container",
                                                 name, false);
}

bool IsInContainerPartition(Profile* profile,
                            std::string_view container,
                            content::WebContents* contents) {
  return !container.empty() &&
         IsInRequestedPartition(profile, container, contents);
}

bool IsInRequestedPartition(Profile* profile,
                            std::string_view container,
                            content::WebContents* contents) {
  if (!contents || !profile || contents->GetBrowserContext() != profile) {
    return false;
  }
  const content::StoragePartitionConfig expected =
      container.empty()
          ? content::StoragePartitionConfig::CreateDefault(profile)
          : ContainerPartitionConfig(profile, container);
  if (!container.empty() && expected.is_default()) return false;
  content::StoragePartition* actual =
      content::BrowserContext::GetStoragePartition(
          profile, contents->GetSiteInstance());
  return actual && actual->GetConfig() == expected;
}

scoped_refptr<content::SiteInstance> ContainerSiteInstance(
    Profile* profile,
    std::string_view container,
    const GURL& url) {
  const content::StoragePartitionConfig config =
      ContainerPartitionConfig(profile, container);
  if (config.is_default()) {
    return nullptr;
  }
  return content::SiteInstance::CreateForFixedStoragePartition(profile, url,
                                                               config);
}

void ClearContainerPartitions(Profile* profile,
                              uint32_t mask,
                              bool clear_cache,
                              base::Time begin,
                              base::Time end,
                              base::OnceClosure done) {
  if (!profile || (!mask && !clear_cache)) {
    std::move(done).Run();
    return;
  }
  std::set<std::string> names;
  const base::FilePath directory = profile->GetPath()
                                       .AppendASCII("Storage")
                                       .AppendASCII("Partitions")
                                       .AppendASCII("ardia-container");
  base::FileEnumerator partitions(directory, false,
                                  base::FileEnumerator::DIRECTORIES);
  for (base::FilePath path = partitions.Next(); !path.empty();
       path = partitions.Next()) {
    const std::string name = path.BaseName().MaybeAsASCII();
    if (!name.empty()) names.insert(name);
  }
  content::BrowserContext::ForEachStoragePartition(
      profile, [&names](content::StoragePartition* p) {
    const auto& config = p->GetConfig();
    if (config.partition_domain() == "ardia-container") {
      names.insert(config.partition_name());
    }
  });
  if (names.empty()) {
    std::move(done).Run();
    return;
  }
  const size_t tasks_per_partition = static_cast<size_t>(mask != 0) +
                                     static_cast<size_t>(clear_cache);
  base::RepeatingClosure barrier = base::BarrierClosure(
      names.size() * tasks_per_partition, std::move(done));
  for (const std::string& name : names) {
    const content::StoragePartitionConfig config =
        content::StoragePartitionConfig::Create(profile, "ardia-container",
                                                name, false);
    content::StoragePartition* partition =
        content::BrowserContext::GetStoragePartition(profile, config);
    if (mask) {
      partition->ClearData(mask, nullptr, {}, nullptr, false, begin, end,
                           base::BindOnce(barrier));
    }
    if (clear_cache) {
      partition->ClearHttpAndMediaCaches(begin, end, {},
                                         base::BindOnce(barrier));
    }
  }
}

void DeleteContainerPartition(Profile* profile,
                              std::string_view container,
                              base::OnceCallback<void(bool)> done) {
  const content::StoragePartitionConfig config =
      ContainerPartitionConfig(profile, container);
  if (!profile || config.is_default()) {
    std::move(done).Run(false);
    return;
  }
  for (content::WebContentsImpl* contents :
       content::WebContentsImpl::GetAllWebContents()) {
    if (contents->GetBrowserContext() != profile) continue;
    content::StoragePartition* partition =
        content::BrowserContext::GetStoragePartition(
            profile, contents->GetSiteInstance());
    if (partition && partition->GetConfig() == config) {
      std::move(done).Run(false);
      return;
    }
  }
  content::StoragePartition* partition =
      content::BrowserContext::GetStoragePartition(profile, config, false);
  const base::FilePath path = partition
                                  ? partition->GetPath()
                                  : profile->GetPath()
                                        .AppendASCII("Storage")
                                        .AppendASCII("Partitions")
                                        .AppendASCII(config.partition_domain())
                                        .AppendASCII(config.partition_name());
  auto remove_path = base::BindOnce(
      [](base::FilePath path, base::OnceCallback<void(bool)> done) {
        base::ThreadPool::PostTaskAndReplyWithResult(
            FROM_HERE, {base::MayBlock(), base::TaskPriority::BEST_EFFORT},
            base::BindOnce(&base::DeletePathRecursively, std::move(path)),
            std::move(done));
      },
      path, std::move(done));
  if (!partition) {
    std::move(remove_path).Run();
    return;
  }
  base::RepeatingClosure cleared =
      base::BarrierClosure(2, std::move(remove_path));
  partition->ClearData(content::StoragePartition::REMOVE_DATA_MASK_ALL,
                       nullptr, {}, nullptr, true, base::Time(),
                       base::Time::Max(), base::BindOnce(cleared));
  partition->ClearHttpAndMediaCaches(base::Time(), base::Time::Max(), {},
                                     base::BindOnce(cleared));
}

}
