// Copyright 2026 Ardia. Apache-2.0.

#ifndef CHROME_BROWSER_ARDIA_AC_CONTAINER_PARTITIONS_H_
#define CHROME_BROWSER_ARDIA_AC_CONTAINER_PARTITIONS_H_

#include <string_view>
#include <cstdint>

#include "base/memory/scoped_refptr.h"
#include "base/functional/callback_forward.h"
#include "base/time/time.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/storage_partition_config.h"
#include "url/gurl.h"

class Profile;
namespace content {
class WebContents;
}

namespace ardia {

scoped_refptr<content::SiteInstance> ContainerSiteInstance(
    Profile* profile,
    std::string_view container,
    const GURL& url);

content::StoragePartitionConfig ContainerPartitionConfig(
    Profile* profile,
    std::string_view container);

bool IsInContainerPartition(Profile* profile,
                            std::string_view container,
                            content::WebContents* contents);
bool IsInRequestedPartition(Profile* profile,
                            std::string_view container,
                            content::WebContents* contents);

void ClearContainerPartitions(Profile* profile,
                              uint32_t mask,
                              bool clear_cache,
                              base::Time begin,
                              base::Time end,
                              base::OnceClosure done);

void DeleteContainerPartition(Profile* profile,
                              std::string_view container,
                              base::OnceCallback<void(bool)> done);

}

#endif
