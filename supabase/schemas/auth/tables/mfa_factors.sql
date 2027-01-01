CREATE TRIGGER on_auth_mfa_factor_verified_email
  AFTER INSERT OR UPDATE OF status ON auth.mfa_factors
  FOR EACH ROW
  EXECUTE FUNCTION private.enqueue_authenticator_added_email();
