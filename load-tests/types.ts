export interface LoadUser {
  id: string;
  email: string;
  password: string;
  token: string;
  addressId: string;
}
export interface LoadFixture {
  users: LoadUser[];
  weekStart: string;
}
