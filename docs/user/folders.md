# Folders

Status: **Implemented** on `master`. Part of the [user guide](README.md).

Folders sort your entries, like folders on a computer. A folder can hold other folders. Each entry sits in one
folder, or in no folder (the **vault root**).

- [Create a folder](#create-a-folder)
- [Put an entry in a folder](#put-an-entry-in-a-folder)
- [Rename a folder](#rename-a-folder)
- [Move a folder](#move-a-folder)
- [Delete a folder](#delete-a-folder)
- [The folder tree in the side bar](#the-folder-tree-in-the-side-bar)
- [Messages](#messages)

## Create a folder

1. Open **Folders** in the side bar.
2. Under **Create folder**, type the **Folder name**.
3. In **Parent folder**, keep **None (vault root)** for a top-level folder, or pick the folder to put it in.
4. Click **Create folder**.

![The Folders page with three folders: Personal, Personal / Banking and Work](images/folders.png)

**Your folders** lists every folder with its full path, for example `Personal / Banking` for the folder `Banking`
inside `Personal`. A vault without folders says "No folders yet. Create one above."

You can also create a folder from the side bar: right-click a folder, then **Create subfolder**.

## Put an entry in a folder

Open the entry with **Edit** (or create a new one), choose the folder in **Folder**, then save. **No folder** puts
the entry back at the vault root. See [Entries](entries.md#create-an-entry).

The **FOLDER** column of the vault list shows the folder of each entry.

## Rename a folder

On the **Folders** page, click **Rename** on the folder's row, type the new name, then click **Save name** (or
**Cancel**).

From the side bar: right-click the folder, then **Rename…**.

## Move a folder

Moving a folder takes its subfolders and their entries with it.

1. On the **Folders** page, click **Move…** on the folder's row (or right-click it in the side bar, then **Move…**).
2. A window "Move folder “Work”" asks for the **Destination**: **Vault root**, or another folder. The folder itself and
   the folders inside it are not offered, so a folder cannot be moved into itself.
3. Click **Move** (the button shows **Moving…**), or **Cancel**.

In the side bar, you can also drag a folder onto another folder to move it there, or onto an empty part of the tree
to move it to the vault root.

## Delete a folder

1. Click **Delete** on the folder's row (or right-click it in the side bar, then **Delete…**).
2. Your browser asks: "Delete the folder "Personal"? Its resources and subfolders move to the vault root; nothing else
   is deleted."
3. Confirm.

**Deleting a folder never deletes entries.** The entries and the subfolders it held go to the vault root.

## The folder tree in the side bar

Under **FOLDERS**, the side bar shows your folders as a tree.

- Click the arrow next to a folder to open or close it (**Expand** / **Collapse**).
- Right-click a folder for its menu: **Create subfolder**, **Rename…**, **Move…**, **Delete…**.
- With the keyboard: the arrow keys move in the tree, Home and End go to the first and last folder, and Shift+F10 or
  the menu key opens the folder menu.
- Drag and drop moves a folder (see [Move a folder](#move-a-folder)).

![The menu of the folder Work in the side bar: Create subfolder, Rename…, Move…, Delete…](images/folder-context-menu.png)

Clicking a folder in the tree does not filter the vault list in this version. To see the entries of a folder, look at
the **FOLDER** column, or give those entries a tag and [filter by tag](tags.md#filter-the-vault-by-tag).

## Messages

| Message | What it means |
|---|---|
| "Enter a folder name." | The name is empty. |
| "Could not load the folders." | The server did not answer. Reload later. |
| "Could not create the folder." / "Could not rename the folder." / "Could not move the folder." / "Could not delete the folder." | The action failed. When the server gives a reason, the app shows that reason instead. |

Folder names are stored readable by the server. Do not put a secret in them: see
[Security](security.md#what-the-server-can-and-cannot-read).
