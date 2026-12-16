import os
import shutil
from pathlib import Path
from app.config import settings


def ensure_storage():
    Path(settings.FILE_STORAGE_PATH).mkdir(parents=True, exist_ok=True)


def _safe_child_path(dir_path: Path, filename: str) -> Path:
    """Имя файла из multipart никогда не должно выходить за пределы каталога хранилища."""
    safe_name = Path(filename or "file").name or "file"
    dir_resolved = dir_path.resolve()
    target = (dir_resolved / safe_name).resolve()
    if dir_resolved not in target.parents and target != dir_resolved:
        raise ValueError("Недопустимое имя файла")
    return target


def save_file(task_id: int, submission_id: int, filename: str, content: bytes) -> str:
    """Сохраняет загруженный файл и возвращает относительный путь."""
    ensure_storage()
    dir_path = Path(settings.FILE_STORAGE_PATH) / f"task_{task_id}" / f"submission_{submission_id}"
    dir_path.mkdir(parents=True, exist_ok=True)
    file_path = _safe_child_path(dir_path, filename)
    with open(file_path, "wb") as f:
        f.write(content)
    return str(file_path)


def delete_submission_files(task_id: int, submission_id: int):
    """Удаляет все файлы сдачи после проверки."""
    dir_path = Path(settings.FILE_STORAGE_PATH) / f"task_{task_id}" / f"submission_{submission_id}"
    dir_path.mkdir(parents=True, exist_ok=True)
    if dir_path.exists():
        shutil.rmtree(dir_path)
