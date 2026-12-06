import { ADDRESS_FIELDS } from '../constants';
import { TextField } from '../shared/TextField';
import type { FieldErrors, ShippingAddress } from '../types';

export interface AddressFormProps {
  values: ShippingAddress;
  onChange: (values: ShippingAddress) => void;
  /** Keys in API form: `address.name`, `address.street`, `address.city`, `address.postal_code`, `address.country`. */
  errors?: FieldErrors | null;
  disabled?: boolean;
}

/** R4.5 shipping address (physical items only): 5 required fields with per-field errors. */
export function AddressForm({ values, onChange, errors, disabled }: AddressFormProps) {
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-1 text-sm font-bold text-slate-900">Shipping address</legend>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {ADDRESS_FIELDS.map((f) => (
          <TextField
            key={f.key}
            containerClassName={f.key === 'name' || f.key === 'street' ? 'sm:col-span-2' : undefined}
            label={f.label}
            required
            autoComplete={f.autoComplete}
            maxLength={f.maxLength}
            value={values[f.key]}
            onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}
            error={errors?.[`address.${f.key}`]}
          />
        ))}
      </div>
    </fieldset>
  );
}
