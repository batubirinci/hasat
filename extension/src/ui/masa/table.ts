import { fromTablePage } from "./route";

// The old data page: table.html?id=N (bookmarks, an open tab after an update) now lives in the masa.
location.replace(fromTablePage(location.search));
