/** A refused (409) share password: what the store and IndexedDB forget. Run with `bun test`. */
import {afterAll, beforeEach, expect, mock, spyOn, test} from 'bun:test';
import {useSaveShareStore} from './saveShareStore';
import {useMapStore} from './mapStore';
import {idb} from '../utils/idb/idb';

const doc = {document_id: 'd1', access: 'edit'} as any;
const conflict = () => new Response(JSON.stringify({detail: 'different password'}), {status: 409});

let savedPassword: string;
spyOn(idb, 'getDocument').mockImplementation(
  async () => ({password: savedPassword, document_metadata: {access: 'edit'}}) as any
);
const updatePassword = spyOn(idb, 'updatePassword').mockImplementation(async (_id, pw) => {
  savedPassword = pw;
});
const fetchSpy = spyOn(globalThis, 'fetch');
afterAll(() => mock.restore());

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
// Loading the plan runs the store's reset-from-IndexedDB subscription; let it settle.
beforeEach(async () => {
  savedPassword = '';
  useMapStore.setState({mapDocument: doc});
  await flush();
  updatePassword.mockClear();
  useMapStore.setState({notification: {message: ''}} as any);
});

test('a different typed password keeps the saved one and shows the error inline', async () => {
  savedPassword = 'alpha';
  useSaveShareStore.getState().setPassword('alpha1');
  fetchSpy.mockResolvedValueOnce(conflict());
  await useSaveShareStore.getState().updatePassword(doc, 'alpha1');

  expect(updatePassword).not.toHaveBeenCalled();
  expect(useSaveShareStore.getState().password).toBe('alpha');
  expect(useSaveShareStore.getState().passwordError).toBe('different password');
  expect(useMapStore.getState().notification.message).toBe('');
});

test('an empty field on a password plan asks for it instead of copying the secret link', async () => {
  useMapStore.setState({mapDocument: {...doc, password_required: true}});
  useSaveShareStore.setState({password: '', sharingMode: 'edit'});
  fetchSpy.mockClear();

  expect(await useSaveShareStore.getState().generateLink()).toBe(false);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(useSaveShareStore.getState().passwordError).toContain('already has a password');
});

test('a stale saved password is forgotten, and typing clears the error', async () => {
  savedPassword = 'bravo';
  useSaveShareStore.getState().setPassword('bravo');
  useSaveShareStore.setState({sharingMode: 'edit'});
  fetchSpy.mockResolvedValueOnce(conflict());

  expect(await useSaveShareStore.getState().generateLink()).toBe(false);
  expect(savedPassword).toBe('');
  expect(useSaveShareStore.getState().password).toBe('');
  expect(useSaveShareStore.getState().passwordError).toBe('different password');

  useSaveShareStore.getState().setPassword('c');
  expect(useSaveShareStore.getState().passwordError).toBe('');
});
