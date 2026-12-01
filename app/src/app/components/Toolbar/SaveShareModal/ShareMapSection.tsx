import {useIdbDocument} from '@/app/hooks/useIdbDocument';
import {useMapStore} from '@/app/store/mapStore';
import {useSaveShareStore} from '@/app/store/saveShareStore';
import {ACCESS_STATES} from '@constants/document/state';
import {EyeClosedIcon, EyeOpenIcon, Pencil1Icon} from '@radix-ui/react-icons';
import {Button, Flex, Heading, Select, Text, TextField} from '@radix-ui/themes';
import {useState} from 'react';

export const ShareMapSection: React.FC<{isEditing: boolean}> = ({isEditing}) => {
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const password = useSaveShareStore(state => state.password);
  const setPassword = useSaveShareStore(state => state.setPassword);
  const passwordError = useSaveShareStore(state => state.passwordError);
  const sharingMode = useSaveShareStore(state => state.sharingMode);
  const setSharingMode = useSaveShareStore(state => state.setSharingMode);
  const updatePassword = useSaveShareStore(state => state.updatePassword);
  const mapDocument = useMapStore(state => state.mapDocument);
  const userMap = useIdbDocument(mapDocument?.document_id);
  const handleSetPassword = (password: string) => updatePassword(mapDocument, password);
  // Both, not IndexedDB alone: a refused (409) password is cleared from the
  // store before this component's IndexedDB copy refreshes.
  const passwordSaved = !!userMap?.password && !!password;

  if (!mapDocument || !isEditing) {
    return null;
  }

  return (
    <Flex direction="column" gap="2">
      <Heading as="h3" size="5">
        Map sharing
      </Heading>
      <Select.Root onValueChange={setSharingMode} value={sharingMode} size="3">
        <Select.Trigger className="h-auto" />
        <Select.Content>
          <Select.Item value="read" className="h-auto">
            <Flex direction="row" gap="2" align="center" className="max-w-full py-2">
              <EyeOpenIcon />
              <Flex direction="column">
                <Text weight="bold">Frozen</Text>
                <Text>
                  Share a frozen version of the plan with a simple url. Viewers must make a copy in
                  order to edit it.
                </Text>
              </Flex>
            </Flex>
          </Select.Item>
          <Select.Item value="edit" className="h-auto">
            <Flex direction="row" gap="2" align="center" className="max-w-full py-2">
              <Pencil1Icon />
              <Flex direction="column">
                <Text weight="bold">Editable</Text>
                <Text>
                  Share an editable version of the plan with a private id in the url. Anyone with
                  the link and the password can edit the map.
                </Text>
              </Flex>
            </Flex>
          </Select.Item>
        </Select.Content>
      </Select.Root>
      {sharingMode === ACCESS_STATES.EDIT && (
        <Flex direction="column" gap="2">
          <Text>Password (optional)</Text>
          <Flex direction="row" gap="2">
            <TextField.Root
              value={password}
              onChange={e => setPassword(e.target.value)}
              disabled={passwordSaved}
              className="flex-1"
              // No local copy (another device, cleared storage): say a password
              // exists rather than invite a different one that will 409.
              placeholder={
                password ||
                (mapDocument.password_required
                  ? 'A password is already set. Enter it to share with it'
                  : 'Enter a password for your map')
              }
            />
            {passwordSaved ? (
              <Button variant="soft" onClick={() => setShowPassword(p => !p)}>
                {showPassword ? <EyeClosedIcon /> : <EyeOpenIcon />}
              </Button>
            ) : password.length > 0 ? (
              <Button variant="soft" onClick={() => handleSetPassword(password)}>
                Save
              </Button>
            ) : null}
          </Flex>
          {passwordError && (
            <Text size="2" color="red" role="alert">
              {passwordError}
            </Text>
          )}
        </Flex>
      )}
    </Flex>
  );
};
