from typing import Any
from uuid import uuid4

from ..models.posting_card import CompensationLineage, InvalidPostingCardContent
from ..models.posting_details import CompensationEntry, FactOrigin


def _lineage_from_snapshots(
    current: tuple[CompensationEntry, ...],
    original: tuple[CompensationEntry, ...],
) -> tuple[CompensationLineage, ...]:
    # A legacy row with ambiguous history cannot reclaim an archived source.
    return tuple(
        CompensationLineage(
            key=f"row:{index}",
            original=entry
            if current == original
            or (current.count(entry) == original.count(entry) == 1)
            else None,
        )
        for index, entry in enumerate(current)
    )


def _match_legacy_rows(
    current_values: tuple[dict[str, Any], ...],
    requested: tuple[dict[str, Any], ...],
) -> tuple[int | None, ...]:
    # Old requests describe values only. Reserve unchanged positions first.
    retained = (
        {
            index
            for index, (saved, draft) in enumerate(
                zip(current_values, requested, strict=True)
            )
            if saved == draft
        }
        if len(current_values) == len(requested)
        else set()
    )
    available = [index for index in range(len(current_values)) if index not in retained]
    indices = []
    for position, draft in enumerate(requested):
        if position in retained:
            indices.append(position)
            continue
        matched = next(
            (index for index in available if current_values[index] == draft), None
        )
        if matched is not None:
            available.remove(matched)
        indices.append(matched)
    return tuple(indices)


def _match_legacy_lineage(
    current_values: tuple[dict[str, Any], ...],
    requested: tuple[dict[str, Any], ...],
    display_indices: tuple[int | None, ...],
) -> tuple[int | None, ...]:
    # Equal rows keep their distinct lineage only if the entire group stays put.
    indices = []
    for entry, index in zip(requested, display_indices, strict=True):
        previous = tuple(
            position for position, value in enumerate(current_values) if value == entry
        )
        following = tuple(
            position for position, value in enumerate(requested) if value == entry
        )
        unique = len(previous) == len(following) == 1
        indices.append(index if unique or previous == following else None)
    unmatched = [position for position, index in enumerate(indices) if index is None]
    if len(current_values) == len(requested) and len(unmatched) == 1:
        position = unmatched[0]
        if position not in indices and all(
            value == requested[position][field]
            for field, value in current_values[position].items()
            if field not in {"minimum_amount", "maximum_amount"}
        ):
            indices[position] = position
    return tuple(indices)


def edit_compensation(
    current: tuple[CompensationEntry, ...],
    original: tuple[CompensationEntry, ...],
    requested: tuple[dict[str, Any], ...],
    indices: tuple[int | None, ...] | None,
    lineage: tuple[CompensationLineage, ...] | None,
) -> tuple[tuple[CompensationEntry, ...], tuple[CompensationLineage, ...] | None]:
    current_values = tuple(entry.model_dump(exclude={"origin"}) for entry in current)
    if indices is not None and any(
        index is not None and index >= len(current) for index in indices
    ):
        raise InvalidPostingCardContent("posting.compensation_baseline_invalid")
    if requested == current_values and (
        indices is None or indices == tuple(range(len(current)))
    ):
        return current, lineage
    if lineage is None:
        lineage = _lineage_from_snapshots(current, original)

    legacy = indices is None
    if indices is None:
        display_indices = _match_legacy_rows(current_values, requested)
        indices = _match_legacy_lineage(current_values, requested, display_indices)
    else:
        display_indices = indices

    updated_entries = []
    updated_lineage = []
    for entry, index, displayed in zip(
        requested, indices, display_indices, strict=True
    ):
        linked = lineage[index] if index is not None else None
        if displayed is not None and current_values[displayed] == entry:
            updated_entries.append(current[displayed])
        else:
            # Legacy values can restore a displayed origin without claiming its row.
            if linked is None:
                sources = original if legacy else ()
            else:
                sources = (linked.original,) if linked.original is not None else ()
            origin = next(
                (
                    source.origin
                    for source in sources
                    if source.model_dump(exclude={"origin"}) == entry
                ),
                FactOrigin.USER_DEFINED,
            )
            updated_entries.append(CompensationEntry(**entry, origin=origin))
        updated_lineage.append(
            linked or CompensationLineage(key=f"added:{uuid4()}", original=None)
        )

    return tuple(updated_entries), tuple(updated_lineage)
