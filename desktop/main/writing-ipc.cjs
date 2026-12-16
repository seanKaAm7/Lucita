const { oneOf: commands, $defs: definitions } = require('../../contracts/schemas/writing.json');

function accepts(rule, value) {
  if (rule.$ref) return accepts(definitions[rule.$ref.slice('#/$defs/'.length)], value);
  if (rule.anyOf) return rule.anyOf.some(option => accepts(option, value));
  if (rule.enum && !rule.enum.includes(value)) return false;
  switch (rule.type) {
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'integer': return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum;
    case 'string': {
      if (typeof value !== 'string' || value.length > 2 * rule.maxLength) return false;
      const length = Array.from(value).length;
      return length >= (rule.minLength ?? 0) && length <= rule.maxLength;
    }
    case 'array': return Array.isArray(value) && value.length <= rule.maxItems &&
      Array.from(value).every(item => accepts(rule.items, item));
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value) &&
      rule.required.every(key => Object.hasOwn(value, key)) &&
      Object.keys(value).every(key => Object.hasOwn(rule.properties, key) && accepts(rule.properties[key], value[key]));
    default: return false;
  }
}

function registerWriting(register, engine) {
  for (const {properties} of commands) {
    const channel = properties.method.const;
    register(channel, params => {
      if (!accepts(properties.params, params)) throw new Error('INVALID_PARAMS');
      return engine.request(channel, params);
    });
  }
}
module.exports = {registerWriting};
