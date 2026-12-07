// Copyright 2026 Ardia. Apache-2.0.

#ifndef CHROME_BROWSER_ARDIA_AC_CONTAINER_PARTITIONS_H_
#define CHROME_BROWSER_ARDIA_AC_CONTAINER_PARTITIONS_H_

#include <string_view>

#include "base/memory/scoped_refptr.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/storage_partition_config.h"
#include "url/gurl.h"

class Profile;

namespace ardia {

scoped_refptr<content::SiteInstance> ContainerSiteInstance(
    Profile* profile,
    std::string_view container,
    const GURL& url);

content::StoragePartitionConfig ContainerPartitionConfig(
    Profile* profile,
    std::string_view container);

}

#endif
