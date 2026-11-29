from collections import defaultdict, deque
from typing import TYPE_CHECKING
from uuid import UUID

from ..models.posting_card import InvalidPostingCardContent, PostingCard, require_ascending_compensation
from ..models.posting_details import FactOrigin, ParsedValue
from ..stores.posting_card_store import PostingCardStore

if TYPE_CHECKING:
    from tracer.api.models.posting_models import UpdatePostingCardRequest


class PostingCardRevisionConflict(ValueError):
    """The submitter has no current baseline for the edit."""


def _edited_responsibilities(
    current: tuple[ParsedValue[str], ...],
    original: tuple[ParsedValue[str], ...],
    values: tuple[str, ...],
    indices: tuple[int | None, ...] | None,
) -> tuple[ParsedValue[str], ...]:
    if indices is not None:
        edited = []
        for value, index in zip(values, indices, strict=True):
            if index is None:
                edited.append(ParsedValue[str](value=value, origin=FactOrigin.USER_DEFINED))
            elif index >= len(current) or current[index].value != value:
                raise InvalidPostingCardContent("posting.responsibility_baseline_invalid")
            else:
                edited.append(current[index])
        return tuple(edited)

    # Legacy callers cannot distinguish equal strings, so retain them in current order.
    by_value = defaultdict(deque)
    original_origins = {}
    for fact in current:
        by_value[fact.value].append(fact)
    for fact in original:
        original_origins.setdefault(fact.value, fact.origin)
    return tuple(
        by_value[value].popleft() if by_value[value] else ParsedValue[str](
            value=value, origin=original_origins.get(value, FactOrigin.USER_DEFINED),
        )
        for value in values
    )


class UpdatePostingCardService:
    """Update the editable content of stored posting cards.

    Args:
        store: The posting card store to use.
    """

    def __init__(self, store: PostingCardStore):
        self._posting_card_store = store

    def update_user_content(
        self,
        card_key: UUID,
        request: "UpdatePostingCardRequest",
    ) -> tuple[PostingCard, bool] | None:
        def apply(current: PostingCard, original: PostingCard) -> PostingCard:
            if request.expected_revision is None:
                raise PostingCardRevisionConflict("posting.card_revision_required")
            if request.expected_revision != current.revision:
                raise PostingCardRevisionConflict("posting.card_revision_conflict")
            return self._updated_content(current, original, request)

        return self._posting_card_store.update_current(card_key, apply)

    @staticmethod
    def _updated_content(
        card: PostingCard,
        original_card: PostingCard,
        request: "UpdatePostingCardRequest",
    ) -> PostingCard:
        """Update allowed fields while preserving sources and card metadata."""
        payload = card.model_dump()
        saved_identity = card.posting.identity
        original_identity = original_card.posting.identity
        identity_values = {
            "canonical_posting_url": request.canonical_posting_url,
            "source_platform": request.source_platform,
            "published_on": request.published_on,
            "posting_language": request.posting_language,
            "position_title": request.position_title,
            "company_name": request.company_name,
            "department_name": request.department_name,
            "external_job_id": request.external_job_id,
        }
        # Update only these Identity values; preserve the original snapshot and source.
        for field, value in identity_values.items():
            if not request.changes(field):
                continue
            saved_field = getattr(saved_identity, field)
            saved_value = saved_field.value if saved_field is not None else None
            if value == saved_value:
                continue

            if value is None:
                payload["posting"]["identity"][field] = None
            else:
                original_field = getattr(original_identity, field)
                origin = FactOrigin.USER_DEFINED
                if original_field is not None and value == original_field.value:
                    origin = original_field.origin
                payload["posting"]["identity"][field] = {
                    "value": value,
                    "origin": origin,
                }

        saved_summary = card.posting.role_content.role_summary
        saved_summary_value = (
            saved_summary.value if saved_summary is not None else None
        )

        if request.changes("role_summary") and request.role_summary != saved_summary_value:
            if request.role_summary is None:
                payload["posting"]["role_content"]["role_summary"] = None
            else:
                original_summary = original_card.posting.role_content.role_summary
                origin = FactOrigin.USER_DEFINED
                if (
                    original_summary is not None
                    and request.role_summary == original_summary.value
                ):
                    origin = original_summary.origin

                payload["posting"]["role_content"]["role_summary"] = {
                    "value": request.role_summary,
                    "origin": origin,
                }

        current_responsibilities = card.posting.role_content.responsibilities
        if request.changes("responsibilities") and (
            request.responsibility_indices is not None
            or request.responsibilities != tuple(fact.value for fact in current_responsibilities)
        ):
            payload["posting"]["role_content"]["responsibilities"] = _edited_responsibilities(
                current_responsibilities,
                original_card.posting.role_content.responsibilities,
                request.responsibilities,
                request.responsibility_indices,
            )

        saved_domains = tuple(
            domain.value for domain in card.posting.role_content.domains
        )
        if request.changes("role_domains") and request.role_domains != saved_domains:
            updated_domains = []
            original_domains = original_card.posting.role_content.domains

            for value in request.role_domains:
                origin = FactOrigin.USER_DEFINED
                for original_domain in original_domains:
                    if value == original_domain.value:
                        origin = original_domain.origin
                        break

                updated_domains.append({"value": value, "origin": origin})

            payload["posting"]["role_content"]["domains"] = updated_domains

        saved_groups = [
            group.model_dump(exclude={"origin"})
            for group in card.posting.requirements.groups
        ]
        requested_groups = [group.model_dump() for group in request.requirement_groups]
        # The editor groups boxes by importance; cross-section order is not an edit.
        sorted_requested_groups = sorted(requested_groups, key=lambda group: group["importance"])
        if request.changes("requirement_groups") and sorted_requested_groups != sorted(
            saved_groups, key=lambda group: group["importance"]
        ):
            original_groups = original_card.posting.requirements.groups
            original_group_values = [
                group.model_dump(exclude={"origin"}) for group in original_groups
            ]
            if sorted_requested_groups == sorted(original_group_values, key=lambda group: group["importance"]):
                # Also restore the original ordering when restoring all groups.
                updated_groups = [group.model_dump() for group in original_groups]
            else:
                updated_groups = []
                for group in requested_groups:
                    origin = FactOrigin.USER_DEFINED
                    for original_group in original_groups:
                        if group == original_group.model_dump(exclude={"origin"}):
                            origin = original_group.origin
                            break
                    updated_groups.append({**group, "origin": origin})

            payload["posting"]["requirements"]["groups"] = updated_groups

        saved_classification = card.posting.classification
        original_classification = original_card.posting.classification
        classification_values = {
            "workload_type": request.workload_type,
            "contract_type": request.contract_type,
            "seniority": request.seniority,
            "internship_requirement": request.internship_requirement,
            "eligibility": request.eligibility,
        }
        for field, value in classification_values.items():
            if not request.changes(field):
                continue
            saved_field = getattr(saved_classification, field)
            saved_value = saved_field.value if saved_field is not None else None
            if value == saved_value:
                continue

            if value is None:
                payload["posting"]["classification"][field] = None
            else:
                original_field = getattr(original_classification, field)
                origin = FactOrigin.USER_DEFINED
                if original_field is not None and value == original_field.value:
                    origin = original_field.origin
                payload["posting"]["classification"][field] = {
                    "value": value,
                    "origin": origin,
                }

        # Multi-select order has no meaning, just like application channels.
        selection_values = (
            ("classification", "role_families", request.role_families),
            ("work_conditions", "work_modes", request.work_modes),
        )
        for section, field, values in selection_values:
            if not request.changes(field):
                continue
            saved_field = getattr(getattr(card.posting, section), field)
            saved_values = saved_field.value if saved_field is not None else ()
            if set(values) == set(saved_values):
                continue

            original_field = getattr(getattr(original_card.posting, section), field)
            if original_field is not None and set(values) == set(original_field.value):
                field_payload = original_field.model_dump()
            elif not values:
                field_payload = None
            else:
                field_payload = {"value": values, "origin": FactOrigin.USER_DEFINED}
            payload["posting"][section][field] = field_payload

        saved_work_conditions = card.posting.work_conditions
        original_work_conditions = original_card.posting.work_conditions
        work_condition_values = {
            "primary_address": request.primary_address,
            "schedule": request.schedule,
            "travel_requirement": request.travel_requirement,
            "start_on": request.start_on,
            "duration": request.duration,
        }
        for field, value in work_condition_values.items():
            if not request.changes(field):
                continue
            saved_field = getattr(saved_work_conditions, field)
            saved_value = saved_field.value if saved_field is not None else None
            if value == saved_value:
                continue

            if value is None:
                payload["posting"]["work_conditions"][field] = None
            else:
                original_field = getattr(original_work_conditions, field)
                origin = FactOrigin.USER_DEFINED
                if original_field is not None and value == original_field.value:
                    origin = original_field.origin
                payload["posting"]["work_conditions"][field] = {
                    "value": value,
                    "origin": origin,
                }

        # Candidates are plain address strings, without per-item origin metadata.
        if request.changes("address_candidates"):
            payload["posting"]["work_conditions"]["address_candidates"] = request.address_candidates

        saved_hours = saved_work_conditions.weekly_hours
        saved_minimum = saved_hours.minimum if saved_hours is not None else None
        saved_maximum = saved_hours.maximum if saved_hours is not None else None
        minimum, maximum = request.weekly_hours_minimum, request.weekly_hours_maximum
        hours_changed = (minimum, maximum) != (saved_minimum, saved_maximum)
        if (
            request.changes("weekly_hours_minimum")
            and (request.changed_fields is not None or hours_changed)
            and minimum is not None and maximum is not None and minimum > maximum
        ):
            raise InvalidPostingCardContent("posting.weekly_hours_range_invalid")
        if request.changes("weekly_hours_minimum") and hours_changed:
            if minimum is None and maximum is None:
                payload["posting"]["work_conditions"]["weekly_hours"] = None
            else:
                original_hours = original_work_conditions.weekly_hours
                origin = FactOrigin.USER_DEFINED
                if (
                    original_hours is not None
                    and (minimum, maximum) == (original_hours.minimum, original_hours.maximum)
                ):
                    origin = original_hours.origin
                payload["posting"]["work_conditions"]["weekly_hours"] = {
                    "minimum": minimum,
                    "maximum": maximum,
                    "origin": origin,
                }

        saved_entries = [
            entry.model_dump(exclude={"origin"})
            for entry in card.posting.compensation.entries
        ]
        requested_entries = [
            entry.model_dump() for entry in request.compensation_entries
        ]
        indices = request.compensation_indices
        compensation_changed = indices is not None or requested_entries != saved_entries
        if request.changes("compensation_entries") and (
            request.changed_fields is not None or compensation_changed
        ):
            require_ascending_compensation(
                (entry.minimum_amount, entry.maximum_amount) for entry in request.compensation_entries
            )
        if request.changes("compensation_entries") and compensation_changed:
            updated_entries = []
            original_entries = original_card.posting.compensation.entries
            current_entries = card.posting.compensation.entries
            retained_positions = {}
            unmatched_entries = []
            if indices is not None:
                if any(index is not None and index >= len(current_entries) for index in indices):
                    raise InvalidPostingCardContent("posting.compensation_baseline_invalid")
                retained_positions = {
                    position: index for position, index in enumerate(indices)
                    if index is not None and saved_entries[index] == requested_entries[position]
                }
            else:
                # Values-only requests reserve unchanged positions before matching moved rows.
                if len(saved_entries) == len(requested_entries):
                    retained_positions = {
                        index: index for index, (saved, requested) in enumerate(zip(saved_entries, requested_entries, strict=True))
                        if saved == requested
                    }
                unmatched_entries = [
                    (value, current_entries[index]) for index, value in enumerate(saved_entries)
                    if index not in retained_positions
                ]

            for position, entry in enumerate(requested_entries):
                if position in retained_positions:
                    updated_entries.append(current_entries[retained_positions[position]].model_dump())
                    continue
                if indices is not None and indices[position] is None:
                    updated_entries.append({**entry, "origin": FactOrigin.USER_DEFINED})
                    continue
                current_index = next(
                    (index for index, (value, _) in enumerate(unmatched_entries) if entry == value),
                    None,
                )
                if current_index is not None:
                    _, current_entry = unmatched_entries.pop(current_index)
                    updated_entries.append(current_entry.model_dump())
                    continue

                origin = FactOrigin.USER_DEFINED
                for original_entry in original_entries:
                    if entry == original_entry.model_dump(exclude={"origin"}):
                        origin = original_entry.origin
                        break

                updated_entries.append({**entry, "origin": origin})

            payload["posting"]["compensation"]["entries"] = updated_entries

        saved_benefits = tuple(
            benefit.value for benefit in card.posting.compensation.benefits
        )
        if request.changes("benefits") and request.benefits != saved_benefits:
            updated_benefits = []
            original_benefits = original_card.posting.compensation.benefits

            for value in request.benefits:
                origin = FactOrigin.USER_DEFINED
                for original_benefit in original_benefits:
                    if value == original_benefit.value:
                        origin = original_benefit.origin
                        break

                updated_benefits.append({"value": value, "origin": origin})

            payload["posting"]["compensation"]["benefits"] = updated_benefits

        saved_vacation = card.posting.compensation.vacation_days
        saved_vacation_value = (
            saved_vacation.value if saved_vacation is not None else None
        )
        if request.changes("vacation_days") and request.vacation_days != saved_vacation_value:
            if request.vacation_days is None:
                payload["posting"]["compensation"]["vacation_days"] = None
            else:
                original_vacation = original_card.posting.compensation.vacation_days
                origin = FactOrigin.USER_DEFINED
                if (
                    original_vacation is not None
                    and request.vacation_days == original_vacation.value
                ):
                    origin = original_vacation.origin

                payload["posting"]["compensation"]["vacation_days"] = {
                    "value": request.vacation_days,
                    "origin": origin,
                }

        saved_application = card.posting.application_instructions
        original_application = original_card.posting.application_instructions
        saved_channels = saved_application.channels
        saved_channel_values = saved_channels.value if saved_channels is not None else ()
        if request.changes("application_channels") and set(request.application_channels) != set(
            saved_channel_values
        ):
            original_channels = original_application.channels
            if (
                original_channels is not None
                and set(request.application_channels) == set(original_channels.value)
            ):
                channels_payload = original_channels.model_dump()
            elif not request.application_channels:
                channels_payload = None
            else:
                channels_payload = {
                    "value": request.application_channels,
                    "origin": FactOrigin.USER_DEFINED,
                }
            payload["posting"]["application_instructions"]["channels"] = channels_payload

        application_values = {
            "application_url": request.application_url,
            "application_deadline": request.application_deadline,
            "required_email_subject": request.required_email_subject,
        }
        for field, value in application_values.items():
            if not request.changes(field):
                continue
            saved_field = getattr(saved_application, field)
            saved_value = saved_field.value if saved_field is not None else None
            if value == saved_value:
                continue

            if value is None:
                payload["posting"]["application_instructions"][field] = None
            else:
                original_field = getattr(original_application, field)
                origin = FactOrigin.USER_DEFINED
                if original_field is not None and value == original_field.value:
                    origin = original_field.origin
                payload["posting"]["application_instructions"][field] = {
                    "value": value,
                    "origin": origin,
                }

        saved_documents = tuple(
            document.value
            for document in card.posting.application_instructions.required_documents
        )
        if request.changes("required_documents") and request.required_documents != saved_documents:
            updated_documents = []
            original_documents = (
                original_card.posting.application_instructions.required_documents
            )

            for value in request.required_documents:
                origin = FactOrigin.USER_DEFINED
                for original_document in original_documents:
                    if value == original_document.value:
                        origin = original_document.origin
                        break

                updated_documents.append({"value": value, "origin": origin})

            payload["posting"]["application_instructions"]["required_documents"] = (
                updated_documents
            )

        saved_instructions = tuple(
            instruction.value
            for instruction in card.posting.application_instructions.special_instructions
        )
        if request.changes("special_instructions") and request.special_instructions != saved_instructions:
            updated_instructions = []
            original_instructions = (
                original_card.posting.application_instructions.special_instructions
            )

            for value in request.special_instructions:
                origin = FactOrigin.USER_DEFINED
                for original_instruction in original_instructions:
                    if value == original_instruction.value:
                        origin = original_instruction.origin
                        break

                updated_instructions.append({"value": value, "origin": origin})

            payload["posting"]["application_instructions"]["special_instructions"] = (
                updated_instructions
            )

        saved_contact = card.posting.contact
        requested_contact_values = {
            "name": request.contact_name,
            "role": request.contact_role,
            "email": request.contact_email,
            "phone": request.contact_phone,
        }
        saved_contact_values = {
            field: getattr(saved_contact, field, None) for field in requested_contact_values
        }
        contact_values = {
            field: value if request.changes(f"contact_{field}") else saved_contact_values[field]
            for field, value in requested_contact_values.items()
        }
        if contact_values != saved_contact_values:
            original_contact = original_card.posting.contact
            has_contact_values = any(
                value is not None for value in contact_values.values()
            )

            if not has_contact_values and original_contact is None:
                payload["posting"]["contact"] = None
            else:
                # Keep the source even when every contact value is cleared.
                source = {"excerpts": (), "source_urls": ()}
                if saved_contact is not None:
                    source = saved_contact.source.model_dump()
                elif original_contact is not None:
                    source = original_contact.source.model_dump()

                origin = FactOrigin.USER_DEFINED
                if original_contact is not None and all(
                    value == getattr(original_contact, field)
                    for field, value in contact_values.items()
                ):
                    origin = original_contact.origin

                payload["posting"]["contact"] = {
                    "source": source,
                    **contact_values,
                    "origin": origin,
                }

        saved_company_summary = card.posting.company.company_summary
        saved_company_summary_value = (
            saved_company_summary.value if saved_company_summary is not None else None
        )
        if request.changes("company_summary") and request.company_summary != saved_company_summary_value:
            if request.company_summary is None:
                payload["posting"]["company"]["company_summary"] = None
            else:
                original_company_summary = original_card.posting.company.company_summary
                origin = FactOrigin.USER_DEFINED
                if (
                    original_company_summary is not None
                    and request.company_summary == original_company_summary.value
                ):
                    origin = original_company_summary.origin

                payload["posting"]["company"]["company_summary"] = {
                    "value": request.company_summary,
                    "origin": origin,
                }

        saved_industries = tuple(
            industry.value for industry in card.posting.company.industry_tags
        )
        if request.changes("industry_tags") and request.industry_tags != saved_industries:
            updated_industries = []
            original_industries = original_card.posting.company.industry_tags

            for value in request.industry_tags:
                origin = FactOrigin.USER_DEFINED
                for original_industry in original_industries:
                    if value == original_industry.value:
                        origin = original_industry.origin
                        break

                updated_industries.append({"value": value, "origin": origin})

            payload["posting"]["company"]["industry_tags"] = updated_industries

        saved_employee_range = card.posting.company.employee_range
        saved_employee_range_value = (
            saved_employee_range.value if saved_employee_range is not None else None
        )
        if request.changes("employee_range") and request.employee_range != saved_employee_range_value:
            if request.employee_range is None:
                payload["posting"]["company"]["employee_range"] = None
            else:
                original_employee_range = original_card.posting.company.employee_range
                origin = FactOrigin.USER_DEFINED
                if (
                    original_employee_range is not None
                    and request.employee_range == original_employee_range.value
                ):
                    origin = original_employee_range.origin

                payload["posting"]["company"]["employee_range"] = {
                    "value": request.employee_range,
                    "origin": origin,
                }

        for field in ("posting_alias", "user_notes", "tags"):
            if request.changes(field):
                payload[field] = getattr(request, field)
        return PostingCard.model_validate(payload)
