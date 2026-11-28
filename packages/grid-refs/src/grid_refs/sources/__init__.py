from .base import Archive, Source
from .fingrid import Fingrid
from .gb_neso import GbNeso

SOURCES: dict[str, Source] = {s.meta.id: s for s in (GbNeso(), Fingrid())}

__all__ = ["SOURCES", "Archive", "Source"]
