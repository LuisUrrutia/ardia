// Copyright 2026 Ardia. Apache-2.0.

#include "chrome/browser/ardia/ac_container_partitions.h"

#include <string>

#include "base/containers/span.h"
#include "base/hash/sha1.h"
#include "base/strings/string_number_conversions.h"
#include "chrome/browser/profiles/profile.h"
#include "content/public/browser/storage_partition_config.h"

namespace ardia {

content::StoragePartitionConfig ContainerPartitionConfig(
    Profile* profile,
    std::string_view container) {
  if (!profile || container.empty() || profile->IsOffTheRecord()) {
    return {};
  }
  const std::string identity = profile->GetPath().AsUTF8Unsafe() + ":" +
                               std::string(container);
  const std::string digest = base::SHA1HashString(identity);
  const std::string name = base::HexEncode(base::as_byte_span(digest));
  return content::StoragePartitionConfig::Create(profile, "ardia-container",
                                                 name, false);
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

}
